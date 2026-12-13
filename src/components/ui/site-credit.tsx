export function SiteCredit({ className = "" }: { className?: string }) {
  return (
    <footer className={`px-5 text-center text-xs text-muted ${className}`}>
      <p>© 2026 Mis Finanzas. Todos los derechos reservados.</p>
      <a
        href="https://vaural.com.py"
        target="_blank"
        rel="noopener noreferrer"
        className="mt-3 inline-flex min-h-11 text-text items-center gap-2 rounded-full border border-current/20 px-4 text-[11px] normal-case tracking-normal transition-colors hover:border-[#C8F542]"
      >
        <span aria-hidden="true" className="size-1.5 rounded-full bg-[#C8F542]" />
        <span className="opacity-70">Powered by</span>
        <span className="font-bold tracking-[0.2em]">VAURAL</span>
      </a>
    </footer>
  );
}
