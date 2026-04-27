import type { ReactNode } from 'react';

interface PageContainerProps {
  title: string;
  description: string;
  children: ReactNode;
}

export default function PageContainer({ title, description, children }: PageContainerProps) {
  return (
    <div className="page-wrap">
      <div className="page-inner">
        <header className="page-header">
          <p className="app-kicker">Control Panel</p>
          <h2 className="page-title">{title}</h2>
          <p className="page-desc">{description}</p>
        </header>

        <section className="page-surface">{children}</section>
      </div>
    </div>
  );
}
