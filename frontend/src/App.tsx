/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState, useCallback, useRef, useEffect } from 'react';
import { ethers } from 'ethers';
import NetworkStatus from './components/NetworkStatus';
import ChatInterface from './components/ChatInterface';
import PaymentTracker from './components/PaymentTracker';
import AppShell from './components/layout/AppShell';
import type { AppPage } from './components/layout/AppShell';
import PageContainer from './components/layout/PageContainer';
import {
  createSessionCryptoContext,
  decryptWorkerMessage,
  encryptPromptForWorker,
} from './crypto/e2e';

// Config
const RELAY_URL = import.meta.env.VITE_RELAY_URL || 'http://localhost:8001';
const RPC_URL = import.meta.env.VITE_RPC_URL || 'https://rpc-amoy.polygon.technology';
const CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID || '80002');
const CHAIN_NAME = import.meta.env.VITE_CHAIN_NAME || 'Polygon Amoy';
const NATIVE_TOKEN_NAME = import.meta.env.VITE_NATIVE_TOKEN_NAME || 'POL';
const NATIVE_TOKEN_SYMBOL = import.meta.env.VITE_NATIVE_TOKEN_SYMBOL || 'POL';
const BLOCK_EXPLORER_URL =
  import.meta.env.VITE_BLOCK_EXPLORER_URL ?? 'https://amoy.polygonscan.com';
const ESCROW_CONTRACT = import.meta.env.VITE_ESCROW_CONTRACT || '';
const WORKER_STATUS_URL = import.meta.env.VITE_WORKER_STATUS_URL || 'http://localhost:8002';
const RELAY_FEE_ADDRESS =
  import.meta.env.VITE_RELAY_FEE_ADDRESS || '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const PRICE_PER_TOKEN_WEI = 10_000_000_000n; // 10 gwei
const MIN_PROOF_TOKENS = 1n; // compatibility with workers that reject zero-amount proofs

// Minimal ABIs
const ESCROW_ABI = [
  'function deposit() payable',
  'function depositFor(address user) payable',
  'function getEscrow(address) view returns (uint256)',
  'function settle(address,address,address,uint256,bytes32,bytes)',
  'function withdraw(uint256)',
];

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  workerAddress?: string;
  tokenCount?: number;
  isStreaming?: boolean;
}

// Session proof stored for settlement
interface SessionProof {
  workerAddress: string;
  amountWei: bigint;
  sessionId: string;
  signature: string;
}

export default function App() {
  // Wallet state
  const [walletAddress, setWalletAddress] = useState('');
  const [isConnected, setIsConnected] = useState(false);
  const signerRef = useRef<ethers.Signer | null>(null);
  const providerRef = useRef<ethers.BrowserProvider | null>(null);
  const sessionWalletRef = useRef<ethers.Wallet | null>(null);

  // App state
  const [messages, setMessages] = useState<Message[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [currentTokens, setCurrentTokens] = useState(0);
  const [escrowBalance, setEscrowBalance] = useState('0.0');
  const [sessionCostEth, setSessionCostEth] = useState('0.000000');
  const [proofsCount, setProofsCount] = useState(0);
  const [canSettle, setCanSettle] = useState(false);
  const [txHash, setTxHash] = useState('');
  const [isSettling, setIsSettling] = useState(false);
  const [sessionId, setSessionId] = useState('');

  // Navigation state
  const [activePage, setActivePage] = useState<AppPage>('chat');

  // Final proof for settlement
  const lastProofRef = useRef<SessionProof | null>(null);

  // Persistent session wallet for auto-signing proofs without MetaMask prompts.
  useEffect(() => {
    let key = localStorage.getItem('depin_session_key');
    if (!key) {
      const w = ethers.Wallet.createRandom();
      key = w.privateKey;
      localStorage.setItem('depin_session_key', key);
    }
    sessionWalletRef.current = new ethers.Wallet(key);
  }, []);

  // MetaMask Wallet Connection

  const connectWallet = useCallback(async () => {
    if (typeof window.ethereum === 'undefined') {
      alert('MetaMask not found. Please install MetaMask to use this app.');
      return;
    }

    try {
      const accounts: string[] = await window.ethereum.request({
        method: 'eth_requestAccounts',
      });

      if (accounts.length === 0) return;

      try {
        await window.ethereum.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: '0x' + CHAIN_ID.toString(16) }],
        });
      } catch (switchErr: any) {
        if (switchErr.code === 4902) {
          const addChainParams: any = {
            chainId: '0x' + CHAIN_ID.toString(16),
            chainName: CHAIN_NAME,
            rpcUrls: [RPC_URL],
            nativeCurrency: { name: NATIVE_TOKEN_NAME, symbol: NATIVE_TOKEN_SYMBOL, decimals: 18 },
          };
          if (BLOCK_EXPLORER_URL) {
            addChainParams.blockExplorerUrls = [BLOCK_EXPLORER_URL];
          }
          await window.ethereum.request({
            method: 'wallet_addEthereumChain',
            params: [addChainParams],
          });
        }
      }

      const bp = new ethers.BrowserProvider(window.ethereum);
      const signer = await bp.getSigner();
      providerRef.current = bp;
      signerRef.current = signer;

      const addr = await signer.getAddress();
      setWalletAddress(addr);
      setIsConnected(true);
    } catch (err) {
      console.error('Wallet connection failed:', err);
    }
  }, []);

  useEffect(() => {
    if (typeof window.ethereum === 'undefined') return;

    const handleAccountsChanged = (accounts: string[]) => {
      if (accounts.length === 0) {
        setIsConnected(false);
        setWalletAddress('');
        signerRef.current = null;
      } else {
        connectWallet();
      }
    };

    const handleChainChanged = () => window.location.reload();

    window.ethereum.on('accountsChanged', handleAccountsChanged);
    window.ethereum.on('chainChanged', handleChainChanged);

    return () => {
      window.ethereum?.removeListener('accountsChanged', handleAccountsChanged);
      window.ethereum?.removeListener('chainChanged', handleChainChanged);
    };
  }, [connectWallet]);

  // Escrow

  const refreshEscrow = useCallback(async () => {
    if (!ESCROW_CONTRACT || !sessionWalletRef.current) return;
    try {
      const readProvider = new ethers.JsonRpcProvider(RPC_URL);
      const contract = new ethers.Contract(ESCROW_CONTRACT, ESCROW_ABI, readProvider);
      const bal = await contract.getEscrow(sessionWalletRef.current.address);
      setEscrowBalance(parseFloat(ethers.formatEther(bal)).toFixed(6));
    } catch {
      // ignore
    }
  }, []);

  // Poll escrow or refresh when connected
  useEffect(() => {
    refreshEscrow();
    const id = setInterval(refreshEscrow, 5000);
    return () => clearInterval(id);
  }, [refreshEscrow]);

  const handleDeposit = useCallback(async () => {
    if (!ESCROW_CONTRACT) {
      alert('Escrow contract not configured.');
      return;
    }
    if (!signerRef.current || !sessionWalletRef.current) {
      alert('Connect your wallet first.');
      return;
    }
    try {
      const contract = new ethers.Contract(ESCROW_CONTRACT, ESCROW_ABI, signerRef.current);
      // One MetaMask tx to fund the persistent session signer used by inference.
      const tx = await contract.depositFor(sessionWalletRef.current.address, {
        value: ethers.parseEther('0.01'),
      });
      await tx.wait();
      await refreshEscrow();
    } catch (err: any) {
      console.error('Deposit failed:', err);
      alert('Deposit failed: ' + (err?.reason || err?.message || 'Unknown error'));
    }
  }, [refreshEscrow]);

  // Inference

  const handleSend = useCallback(
    async (prompt: string) => {
      if (!sessionWalletRef.current) return;

      if (parseFloat(escrowBalance) <= 0) {
        alert('No escrow balance in session key. Connect MetaMask and deposit POL first.');
        return;
      }

      const userMsg: Message = { id: crypto.randomUUID(), role: 'user', content: prompt };
      const assistantMsg: Message = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: '',
        isStreaming: true,
      };

      setMessages((prev) => [...prev, userMsg, assistantMsg]);
      setIsGenerating(true);
      setCurrentTokens(0);
      setProofsCount(0);
      setSessionCostEth('0.000000');
      setCanSettle(false);
      setTxHash('');
      lastProofRef.current = null;

      const sid = ethers.keccak256(ethers.randomBytes(32));
      setSessionId(sid);

      try {
        const workersResp = await fetch(`${RELAY_URL}/workers`);
        const workersData = await workersResp.json();
        const workers: string[] = workersData.workers || [];
        if (workers.length === 0) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsg.id
                ? { ...m, content: 'No workers available.', isStreaming: false }
                : m
            )
          );
          setIsGenerating(false);
          return;
        }

        const workerAddr = workers[0];
        let workerPubkey = '';
        try {
          const statusResp = await fetch(`${WORKER_STATUS_URL}/status`);
          if (statusResp.ok) {
            const statusData = await statusResp.json();
            workerPubkey = statusData.public_key || '';
          }
        } catch {
          /* ignore */
        }
        if (!workerPubkey) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsg.id
                ? { ...m, content: 'Worker has no encryption key available.', isStreaming: false }
                : m
            )
          );
          setIsGenerating(false);
          return;
        }

        const sessionCrypto = await createSessionCryptoContext();
        const encryptedPrompt = await encryptPromptForWorker(prompt, workerPubkey, sessionCrypto);

        let tokenCount = 0;
        let latestSignedAmount = 0n;
        let proofCounter = 0;

        // Sign proofs locally using session wallet (no MetaMask popup spam).
        const signProof = (amount: bigint): string => {
          const msgHash = ethers.solidityPackedKeccak256(
            ['address', 'address', 'uint256', 'bytes32', 'uint256'],
            [workerAddr, RELAY_FEE_ADDRESS, amount, sid, CHAIN_ID]
          );
          return sessionWalletRef.current!.signMessageSync(ethers.getBytes(msgHash));
        };

        const buildProof = (amount: bigint) => {
          const signature = signProof(amount);
          return {
            amount_wei: amount.toString(),
            session_id: sid,
            user_address: sessionWalletRef.current!.address,
            relay_address: RELAY_FEE_ADDRESS,
            signature,
          };
        };

        const initialProofAmount = MIN_PROOF_TOKENS * PRICE_PER_TOKEN_WEI;
        const initialProof = buildProof(initialProofAmount);
        latestSignedAmount = initialProofAmount;
        proofCounter = 1;
        setProofsCount(proofCounter);

        lastProofRef.current = {
          workerAddress: workerAddr,
          amountWei: initialProofAmount,
          sessionId: sid,
          signature: initialProof.signature,
        };

        const wsUrl = RELAY_URL.replace('http://', 'ws://').replace('https://', 'wss://');
        const ws = new WebSocket(`${wsUrl}/client/connect/${workerAddr}/${sid}`);

        const sendPaymentUpdate = (tokens: number) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const billedTokens =
            BigInt(tokens) > MIN_PROOF_TOKENS ? BigInt(tokens) : MIN_PROOF_TOKENS;
          const nextAmount = billedTokens * PRICE_PER_TOKEN_WEI;
          if (nextAmount === latestSignedAmount) return;

          const nextProof = buildProof(nextAmount);
          ws.send(
            JSON.stringify({
              type: 'payment_update',
              session_id: sid,
              payment_proof: nextProof,
            })
          );

          latestSignedAmount = nextAmount;
          proofCounter += 1;
          setProofsCount(proofCounter);
          lastProofRef.current = {
            workerAddress: workerAddr,
            amountWei: nextAmount,
            sessionId: sid,
            signature: nextProof.signature,
          };
        };

        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              type: 'inference_request',
              session_id: sid,
              encrypted_prompt: encryptedPrompt,
              payment_proof: initialProof,
              user_pubkey: sessionCrypto.publicKeyHex,
            })
          );
        };

        ws.onmessage = (event) => {
          void (async () => {
            try {
              const data = JSON.parse(event.data);

              if (data.type === 'token') {
                if (typeof data.content_enc !== 'string') {
                  throw new Error('Encrypted token payload missing from worker');
                }

                const token = await decryptWorkerMessage(data.content_enc, sessionCrypto);
                tokenCount = data.token_count || tokenCount + 1;
                const runningCost = BigInt(tokenCount) * PRICE_PER_TOKEN_WEI;

                setCurrentTokens(tokenCount);
                setSessionCostEth(parseFloat(ethers.formatEther(runningCost)).toFixed(6));

                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsg.id
                      ? { ...m, content: m.content + token, workerAddress: workerAddr }
                      : m
                  )
                );
                sendPaymentUpdate(tokenCount);
              } else if (data.type === 'done') {
                const finalTokens = data.total_tokens || tokenCount;
                const finalCost = BigInt(finalTokens) * PRICE_PER_TOKEN_WEI;

                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsg.id
                      ? { ...m, isStreaming: false, tokenCount: finalTokens }
                      : m
                  )
                );
                setCurrentTokens(finalTokens);
                setSessionCostEth(parseFloat(ethers.formatEther(finalCost)).toFixed(6));
                setIsGenerating(false);
                setCanSettle(false);

                // Push final exact proof before closing.
                sendPaymentUpdate(finalTokens);

                setTimeout(() => ws.close(), 75);
              } else if (data.type === 'error') {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsg.id
                      ? {
                          ...m,
                          content: m.content + `\n\nError: ${data.message}`,
                          isStreaming: false,
                        }
                      : m
                  )
                );
                setIsGenerating(false);
                ws.close();
              }
            } catch (err) {
              const message = err instanceof Error ? err.message : 'Unknown decryption error';
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsg.id
                    ? { ...m, content: `Error: ${message}`, isStreaming: false }
                    : m
                )
              );
              setIsGenerating(false);
              ws.close();
            }
          })();
        };

        ws.onerror = () => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsg.id
                ? { ...m, content: 'Connection error.', isStreaming: false }
                : m
            )
          );
          setIsGenerating(false);
        };
      } catch (err) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsg.id ? { ...m, content: `Error: ${err}`, isStreaming: false } : m
          )
        );
        setIsGenerating(false);
      }
    },
    [escrowBalance]
  );

  // Settlement (Real on-chain)

  const handleSettle = useCallback(async () => {
    if (!ESCROW_CONTRACT || !signerRef.current || !sessionWalletRef.current) {
      alert('Connect MetaMask first.');
      return;
    }
    if (!lastProofRef.current) {
      alert('No payment proof to settle.');
      return;
    }

    setIsSettling(true);
    try {
      const proof = lastProofRef.current;
      const contract = new ethers.Contract(ESCROW_CONTRACT, ESCROW_ABI, signerRef.current);

      const tx = await contract.settle(
        sessionWalletRef.current.address,
        proof.workerAddress,
        RELAY_FEE_ADDRESS,
        proof.amountWei,
        proof.sessionId,
        proof.signature
      );
      const receipt = await tx.wait();
      setTxHash(receipt.hash);
      setCanSettle(false);
      lastProofRef.current = null;

      await refreshEscrow();
    } catch (err: any) {
      console.error('Settlement error:', err);
      alert('Settlement failed: ' + (err?.reason || err?.message || 'Check console'));
    }
    setIsSettling(false);
  }, [refreshEscrow]);

  const hasEscrow = parseFloat(escrowBalance) > 0;

  return (
    <AppShell
      activePage={activePage}
      onNavigate={setActivePage}
      isConnected={isConnected}
      escrowBalance={escrowBalance}
    >
      {activePage === 'chat' && (
        <ChatInterface
          messages={messages}
          isGenerating={isGenerating}
          currentTokens={currentTokens}
          onSend={handleSend}
          isWalletConnected={isConnected}
          hasEscrow={hasEscrow}
        />
      )}

      {activePage === 'network' && (
        <PageContainer
          title="Network Overview"
          description="Relay, worker availability, and wallet funding status in one place."
        >
          <NetworkStatus
            relayUrl={RELAY_URL}
            escrowBalance={escrowBalance}
            onDeposit={handleDeposit}
            onConnect={connectWallet}
            walletAddress={walletAddress}
            isConnected={isConnected}
          />
        </PageContainer>
      )}

      {activePage === 'payment' && (
        <PageContainer
          title="Payments & Settlement"
          description="Track token usage, proofs, and settlement receipts for each inference session."
        >
          <PaymentTracker
            sessionCostEth={sessionCostEth}
            tokensGenerated={currentTokens}
            proofsCount={proofsCount}
            canSettle={canSettle}
            onSettle={handleSettle}
            txHash={txHash}
            isSettling={isSettling}
            sessionId={sessionId}
          />
        </PageContainer>
      )}
    </AppShell>
  );
}
