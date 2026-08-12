import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Bot, Sparkles, User } from 'lucide-react';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  workerAddress?: string;
  tokenCount?: number;
  isStreaming?: boolean;
}

interface Props {
  messages: Message[];
  isGenerating: boolean;
  currentTokens: number;
  onSend: (prompt: string) => void;
  isWalletConnected: boolean;
  hasEscrow: boolean;
}

export default function ChatInterface({
  messages,
  isGenerating,
  currentTokens,
  onSend,
  isWalletConnected,
  hasEscrow,
}: Props) {
  const canSend = isWalletConnected && hasEscrow && !isGenerating;
  const [input, setInput] = useState('');
  const isSendDisabled = !canSend || !input.trim();
  const messagesEnd = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    messagesEnd.current?.scrollIntoView({ behavior: isGenerating ? 'auto' : 'smooth' });
  }, [messages, isGenerating, currentTokens]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || !canSend) return;
    onSend(input.trim());
    setInput('');
  };

  const inputHint = !isWalletConnected
    ? 'Connect your wallet first to unlock secure session signing.'
    : !hasEscrow
      ? 'Add escrow to open a payment channel for inference.'
      : isGenerating
        ? `Streaming response... ${currentTokens} tokens`
        : 'Press Enter to send • Shift+Enter for new line';

  const placeholder = !isWalletConnected
    ? 'Connect MetaMask to begin'
    : !hasEscrow
      ? 'Deposit escrow to start inference'
      : isGenerating
        ? 'Worker is generating...'
        : 'Ask the network anything...';

  const starterPrompts = [
    'Give me a deployment checklist for this DePIN inference stack.',
    'Summarize current worker health and likely bottlenecks.',
    'How does cryptographic proof tracking reduce settlement risk?',
  ];

  return (
    <div className="chat-root">
      <div className="chat-topbar">
        <div className="chat-topbar-inner">
          <div>
            <p className="app-kicker">Inference Workspace</p>
            <p className="mt-0.5 text-[16px] font-medium">DePIN Assistant</p>
          </div>

          <div className="desktop-pills items-center gap-2 text-xs">
            <span className={`pill ${isWalletConnected ? 'live' : ''}`}>
              {isWalletConnected ? 'Wallet Ready' : 'Wallet Offline'}
            </span>
            <span className={`pill ${hasEscrow ? 'live' : ''}`}>
              {hasEscrow ? 'Escrow Funded' : 'No Escrow'}
            </span>
            <span className="pill">{isGenerating ? `${currentTokens} tokens` : 'Idle'}</span>
          </div>
        </div>
      </div>

      <div className="chat-scroll">
        {messages.length === 0 && (
          <div className="chat-frame">
            <div className="chat-empty">
              <div className="pill inline-flex mb-4">
                <Sparkles size={14} />
                Session-ready conversational relay
              </div>

              <h2 className="chat-empty-title">Ask. Route. Settle.</h2>
              <p className="chat-empty-copy">
                Send prompts to active workers and track tokenized cost signals live while your
                escrow-backed session stays secure.
              </p>

              <div className="chat-starters">
                {starterPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => {
                      setInput(prompt);
                      textareaRef.current?.focus();
                    }}
                    className="chat-starter"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {messages.length > 0 && (
          <div className="chat-frame chat-msg-list">
            {messages.map((msg) => (
              <div key={msg.id} className={`chat-msg-row ${msg.role}`}>
                <div className={`chat-msg-card ${msg.role}`}>
                  <div className={`chat-avatar ${msg.role}`}>
                    {msg.role === 'assistant' ? <Bot size={16} /> : <User size={15} />}
                  </div>

                  <div className="min-w-0">
                    <div className="chat-label">{msg.role === 'user' ? 'You' : 'DePIN AI'}</div>
                    <div className={`chat-bubble ${msg.role}`}>
                      {msg.content}
                      {msg.isStreaming && (
                        <span className="ml-1 inline-block h-2 w-2 animate-pulse rounded-full bg-current opacity-80" />
                      )}
                    </div>

                    {msg.role === 'assistant' && msg.workerAddress && !msg.isStreaming && (
                      <div className="chat-meta font-mono">
                        {msg.workerAddress.slice(0, 6)}...{msg.workerAddress.slice(-4)}
                        {msg.tokenCount !== undefined && ` • ${msg.tokenCount} tokens`}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}

            <div ref={messagesEnd} />
          </div>
        )}
      </div>

      <div className="chat-input-wrap">
        <div className="chat-input-inner">
          <form onSubmit={handleSubmit} className="chat-form">
            <div className="chat-form-row">
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit(e);
                  }
                }}
                placeholder={placeholder}
                disabled={!canSend}
                rows={1}
                className="chat-textarea"
              />

              <button
                type="submit"
                disabled={isSendDisabled}
                className="chat-send"
                aria-label="Send message"
              >
                <ArrowUp size={16} />
              </button>
            </div>
          </form>

          <p className="chat-hint">{inputHint}</p>
        </div>
      </div>
    </div>
  );
}
