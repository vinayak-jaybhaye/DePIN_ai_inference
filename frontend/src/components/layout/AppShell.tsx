import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Activity, Menu, MessageSquareText, WalletCards, X } from 'lucide-react';

export type AppPage = 'chat' | 'network' | 'payment';

interface AppShellProps {
  activePage: AppPage;
  onNavigate: (page: AppPage) => void;
  isConnected: boolean;
  escrowBalance: string;
  children: ReactNode;
}

interface NavItem {
  id: AppPage;
  label: string;
  icon: ReactNode;
  hint: string;
}

export default function AppShell({
  activePage,
  onNavigate,
  isConnected,
  escrowBalance,
  children,
}: AppShellProps) {
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  const navItems: NavItem[] = useMemo(
    () => [
      {
        id: 'chat',
        label: 'Inference Chat',
        icon: <MessageSquareText size={16} />,
        hint: 'Talk to workers',
      },
      {
        id: 'network',
        label: 'Network Pulse',
        icon: <Activity size={16} />,
        hint: 'Relay + worker health',
      },
      {
        id: 'payment',
        label: 'Settlement',
        icon: <WalletCards size={16} />,
        hint: 'Proofs and receipts',
      },
    ],
    []
  );

  const handleNavigate = (page: AppPage) => {
    onNavigate(page);
    setIsMobileSidebarOpen(false);
  };

  return (
    <div className="app-shell">
      <aside className="app-sidebar">
        <div className="app-sidebar-header">
          <p className="app-kicker">DePIN Console</p>
          <h1 className="app-title">Inference Control</h1>
          <p className="app-subtitle">Route prompts, monitor workers, settle sessions.</p>
        </div>

        <nav className="nav-wrap">
          {navItems.map((item) => {
            const isActive = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`nav-item ${isActive ? 'active' : ''}`}
              >
                <div className="nav-row">
                  {item.icon}
                  {item.label}
                </div>
                <div className="nav-hint">{item.hint}</div>
              </button>
            );
          })}
        </nav>

        <div className="wallet-block">
          <div className="row-between">
            <span className="kv-label">Wallet</span>
            <span className="status-inline">
              <span className={`status-dot ${isConnected ? 'live' : ''}`} />
              {isConnected ? 'Connected' : 'Offline'}
            </span>
          </div>
          <p className="kv-label mt-2">Escrow Balance</p>
          <p className="kv-value mt-0.5">{escrowBalance} POL</p>
        </div>
      </aside>

      <div className="main-wrap">
        <header className="mobile-header">
          <button
            type="button"
            onClick={() => setIsMobileSidebarOpen(true)}
            className="icon-btn"
            aria-label="Open navigation"
          >
            <Menu size={18} />
          </button>

          <div>
            <div className="text-[13px] font-semibold">DePIN Console</div>
            <div className="text-[10px] uppercase tracking-[0.16em] text-[#8aa0bd]">Inference</div>
          </div>

          <span className="status-inline text-[11px]">
            <span className={`status-dot ${isConnected ? 'live' : ''}`} />
            {isConnected ? 'Live' : 'Offline'}
          </span>
        </header>

        <main className="min-h-0 flex-1">{children}</main>
      </div>

      {isMobileSidebarOpen && (
        <>
          <button
            type="button"
            className="mobile-overlay"
            onClick={() => setIsMobileSidebarOpen(false)}
            aria-label="Close navigation"
          />

          <aside className="mobile-drawer">
            <div className="app-sidebar-header row-between">
              <div>
                <p className="app-kicker">DePIN Console</p>
                <p className="app-title text-[15px]">Inference Control</p>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileSidebarOpen(false)}
                className="icon-btn"
                aria-label="Close navigation"
              >
                <X size={16} />
              </button>
            </div>

            <nav className="nav-wrap">
              {navItems.map((item) => {
                const isActive = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavigate(item.id)}
                    className={`nav-item ${isActive ? 'active' : ''}`}
                  >
                    <div className="nav-row">
                      {item.icon}
                      {item.label}
                    </div>
                  </button>
                );
              })}
            </nav>

            <div className="wallet-block">
              Escrow: <span className="kv-value">{escrowBalance} POL</span>
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
