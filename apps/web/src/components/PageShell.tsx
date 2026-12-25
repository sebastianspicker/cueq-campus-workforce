import { PageTitle } from './PageTitle';

interface PageShellProps {
  title: string;
  description?: string;
  headerAside?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}

export function PageShell({
  title,
  description,
  headerAside,
  className,
  children,
}: PageShellProps) {
  return (
    <div className={className}>
      <PageTitle>{title}</PageTitle>
      <header className="cq-page-header">
        <div>
          <h1>{title}</h1>
          {description ? <p>{description}</p> : null}
        </div>
        {headerAside}
      </header>
      <div className="cq-page-content">{children}</div>
    </div>
  );
}
