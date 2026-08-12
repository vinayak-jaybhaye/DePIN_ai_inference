import { useEffect, useState } from 'react';
import { Cpu, Network, Wallet } from 'lucide-react';

const WORKER_STATUS_URL = import.meta.env.VITE_WORKER_STATUS_URL || 'http://localhost:8002';

interface SessionEvent {
  timestamp: string;
  session_id: string;
  state: string;
  user_address: string;
  amount_wei: string;
  tokens: number;
  error_code: string;
  note: string;
}

interface Worker {
  address: string;
  model: string;
  pricePerToken: string;
  activeSessions: number;
  totalEarnedWei: string;
  completedSessions: number;
  rejectedSessions: number;
  failedSessions: number;
  trackedPaymentProofs: number;
  lastEvent: string;
  recentSessions: SessionEvent[];
}

interface Props {
  relayUrl: string;
  escrowBalance: string;
  onDeposit: () => void;
  onConnect: () => void;
  walletAddress: string;
  isConnected: boolean;
}

export default function NetworkStatus({
  relayUrl,
  escrowBalance,
  onDeposit,
  onConnect,
  walletAddress,
  isConnected,
}: Props) {
  const [relayOnline, setRelayOnline] = useState(false);
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [sessions, setSessions] = useState(0);
  const [uptime, setUptime] = useState(0);

  useEffect(() => {
    const poll = async () => {
      try {
        const resp = await fetch(`${relayUrl}/status`);
        if (resp.ok) {
          const data = await resp.json();
          setRelayOnline(true);
          setSessions(data.active_sessions ?? 0);
          setUptime(data.uptime_seconds ?? 0);
        } else {
          setRelayOnline(false);
        }
      } catch {
        setRelayOnline(false);
      }

      try {
        const resp = await fetch(`${relayUrl}/workers`);
        if (resp.ok) {
          const data = await resp.json();
          const workerAddrs: string[] = data.workers ?? [];

          const workerInfos: Worker[] = [];
          for (const addr of workerAddrs) {
            try {
              const wResp = await fetch(`${WORKER_STATUS_URL}/status`);
              if (wResp.ok) {
                const wData = await wResp.json();
                workerInfos.push({
                  address: addr,
                  model: wData.model ?? 'unknown',
                  pricePerToken: String(wData.price_per_token_gwei ?? '10'),
                  activeSessions: wData.active_sessions ?? 0,
                  totalEarnedWei: String(wData.total_earned_wei ?? '0'),
                  completedSessions: wData.metrics?.completed_sessions ?? 0,
                  rejectedSessions: wData.metrics?.rejected_sessions ?? 0,
                  failedSessions: wData.metrics?.failed_sessions ?? 0,
                  trackedPaymentProofs: wData.metrics?.tracked_payment_proofs ?? 0,
                  lastEvent: wData.last_event ?? 'n/a',
                  recentSessions: Array.isArray(wData.recent_sessions) ? wData.recent_sessions : [],
                });
              }
            } catch {
              workerInfos.push({
                address: addr,
                model: 'unknown',
                pricePerToken: '10',
                activeSessions: 0,
                totalEarnedWei: '0',
                completedSessions: 0,
                rejectedSessions: 0,
                failedSessions: 0,
                trackedPaymentProofs: 0,
                lastEvent: 'offline',
                recentSessions: [],
              });
            }
          }
          setWorkers(workerInfos);
        }
      } catch {
        // ignore
      }
    };

    poll();
    const id = setInterval(poll, 5000);
    return () => clearInterval(id);
  }, [relayUrl]);

  const formatUptime = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m}m ${sec}s`;
  };

  const formatPolFromWei = (weiStr: string) => {
    try {
      const wei = BigInt(weiStr || '0');
      const whole = wei / 1000000000000000000n;
      const frac = (wei % 1000000000000000000n).toString().padStart(18, '0').slice(0, 6);
      return `${whole.toString()}.${frac}`;
    } catch {
      return '0.000000';
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 md:p-5">
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="panel">
          <h3 className="section-title">
            <Wallet size={15} className="text-[#8ec5ff]" />
            Wallet Access
          </h3>

          <div className="row-between mb-3">
            <span className="kv-label">Status</span>
            <span className={`pill ${isConnected ? 'live' : ''}`}>
              {isConnected ? 'Connected' : 'Disconnected'}
            </span>
          </div>

          {!isConnected ? (
            <button onClick={onConnect} className="btn-primary">
              Connect MetaMask
            </button>
          ) : (
            <div className="space-y-2">
              <div className="panel-soft">
                <p className="kv-label">Account</p>
                <p className="font-mono text-[12px] mt-1 break-all">{walletAddress}</p>
              </div>

              <div className="panel-soft row-between">
                <span className="kv-label">Escrowed Balance</span>
                <span className="text-[16px] font-semibold">{escrowBalance} POL</span>
              </div>

              <button onClick={onDeposit} className="btn-secondary">
                Deposit 0.01 POL
              </button>
            </div>
          )}
        </section>

        <section className="panel">
          <h3 className="section-title">
            <Network size={15} className="text-[#8ec5ff]" />
            Relay Engine
          </h3>

          <div className="kv-grid">
            <div className="panel-soft kv-row">
              <span className="kv-label">Status</span>
              <span className={relayOnline ? 'text-[#b7e8cf]' : 'text-[#f0b4b4]'}>
                {relayOnline ? 'Online' : 'Offline'}
              </span>
            </div>
            <div className="panel-soft kv-row">
              <span className="kv-label">Active Sessions</span>
              <span>{sessions}</span>
            </div>
            <div className="panel-soft kv-row">
              <span className="kv-label">Uptime</span>
              <span>{formatUptime(uptime)}</span>
            </div>
          </div>
        </section>
      </div>

      <section className="panel mt-4">
        <div className="row-between mb-3">
          <h3 className="section-title mb-0">
            <Cpu size={15} className="text-[#8ec5ff]" />
            Worker Fleet
          </h3>
          <span className="pill">{workers.length} connected</span>
        </div>

        <div className="space-y-2">
          {workers.length === 0 ? (
            <div className="panel-muted text-[12px] text-[#9bb0ca]">
              No workers are currently registered with the relay.
            </div>
          ) : (
            workers.map((w) => (
              <article key={w.address} className="panel-soft">
                <div className="row-between mb-2">
                  <span className="font-mono text-[12px]">
                    {w.address.slice(0, 8)}...{w.address.slice(-6)}
                  </span>
                  <span className="pill live">{w.activeSessions} active</span>
                </div>

                <div className="grid gap-1 text-[12px] sm:grid-cols-2">
                  <div className="kv-row">
                    <span className="kv-label">Model</span>
                    <span className="truncate ml-2" title={w.model}>
                      {w.model}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">Price</span>
                    <span>{w.pricePerToken} gwei/token</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">Completed</span>
                    <span>{w.completedSessions}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">Rejected / Failed</span>
                    <span>
                      {w.rejectedSessions} / {w.failedSessions}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">Proofs</span>
                    <span>{w.trackedPaymentProofs}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-label">Earned</span>
                    <span>{formatPolFromWei(w.totalEarnedWei)} POL</span>
                  </div>
                </div>

                <div className="mt-2 text-[11px] text-[#9bb0ca]">Last: {w.lastEvent}</div>

                <div className="mt-1 text-[10px] text-[#90a5c1]">
                  {w.recentSessions.length === 0
                    ? 'No recent sessions.'
                    : w.recentSessions
                        .slice(0, 2)
                        .map((s) => `${s.state} · ${s.session_id.slice(0, 10)}…`)
                        .join(' | ')}
                </div>
              </article>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
