import { CheckCircle2, Landmark, ReceiptText, ShieldCheck } from 'lucide-react';

interface Props {
  sessionCostEth: string;
  tokensGenerated: number;
  proofsCount: number;
  canSettle: boolean;
  onSettle: () => void;
  txHash: string;
  isSettling: boolean;
  sessionId: string;
}

export default function PaymentTracker({
  sessionCostEth,
  tokensGenerated,
  proofsCount,
  canSettle,
  onSettle,
  txHash,
  isSettling,
  sessionId,
}: Props) {
  const hasSession = Boolean(sessionId);

  return (
    <div className="h-full overflow-y-auto p-4 md:p-5">
      <section className="panel">
        <h3 className="section-title">
          <ReceiptText size={15} className="text-[#8ec5ff]" />
          Session Snapshot
        </h3>

        {!hasSession ? (
          <div className="panel-muted text-[12px] text-[#9bb0ca]">
            No active session yet. Start a chat request to generate usage data.
          </div>
        ) : (
          <div className="space-y-2">
            <div className="panel-soft">
              <p className="kv-label">Session ID</p>
              <p className="mt-1 max-h-16 overflow-y-auto break-all font-mono text-[11px]">
                {sessionId}
              </p>
            </div>

            <div className="grid gap-2 sm:grid-cols-3">
              <div className="panel-soft kv-row">
                <span className="kv-label">Tokens</span>
                <span className="font-semibold">{tokensGenerated}</span>
              </div>
              <div className="panel-soft kv-row">
                <span className="kv-label">Cost</span>
                <span className="font-semibold">{sessionCostEth} POL</span>
              </div>
              <div className="panel-soft kv-row">
                <span className="kv-label">Proofs</span>
                <span className="font-semibold">{proofsCount}</span>
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="panel mt-4">
        <h3 className="section-title">
          <Landmark size={15} className="text-[#8ec5ff]" />
          On-Chain Settlement
        </h3>

        {!hasSession && (
          <div className="panel-muted text-[12px] text-[#9bb0ca]">
            Settlement controls activate when a session completes with a final proof.
          </div>
        )}

        {hasSession && !canSettle && !txHash && (
          <div className="panel-muted text-[12px] text-[#9bb0ca]">
            Worker auto-settlement is enabled for this run. Client escrow remains the funding
            source.
          </div>
        )}

        {canSettle && (
          <div className="panel-soft">
            <p className="text-[12px] text-[#d8e6f9]">
              Session complete. Settle the final amount of{' '}
              <span className="font-semibold">{sessionCostEth} POL</span> on-chain.
            </p>

            <button onClick={onSettle} disabled={isSettling} className="btn-primary mt-3">
              {isSettling ? 'Settling...' : 'Settle Channel'}
            </button>
          </div>
        )}
      </section>

      {txHash && (
        <section className="panel mt-4">
          <div className="section-title text-[#b6e7ce] mb-2">
            <CheckCircle2 size={16} />
            Settlement Confirmed
          </div>

          <div className="kv-label text-[11px] uppercase tracking-[0.14em] mb-1 flex items-center gap-1.5">
            <ShieldCheck size={12} />
            Transaction Hash
          </div>

          <div className="panel-soft break-all font-mono text-[11px]">{txHash}</div>
        </section>
      )}
    </div>
  );
}
