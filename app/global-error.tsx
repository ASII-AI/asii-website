"use client";

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body className="bg-[#05070b] text-[#f5f7ff] antialiased">
        <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-start justify-center px-4 py-16">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-300">
            System Recovery
          </p>
          <h1 className="mt-3 text-2xl font-semibold">
            ASII interface temporarily unavailable
          </h1>
          <p className="mt-3 text-sm text-slate-300">
            A critical rendering error occurred. Please retry or reload the
            page.
          </p>
          <button
            type="button"
            onClick={reset}
            className="mt-6 rounded-lg border border-cyan-400/40 bg-cyan-500/10 px-4 py-2 text-sm font-medium text-cyan-100 hover:bg-cyan-500/20"
          >
            Reload View
          </button>
        </main>
      </body>
    </html>
  );
}
