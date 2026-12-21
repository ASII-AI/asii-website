"use client";

export default function ErrorBoundary({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-2xl flex-col items-start justify-center px-4 py-16 text-blue-50">
      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-300">
        Application Error
      </p>
      <h1 className="mt-3 text-2xl font-semibold text-white">
        Unable to render this view right now
      </h1>
      <p className="mt-3 text-sm leading-relaxed text-blue-100/75">
        An unexpected error occurred. Internal diagnostics are withheld from
        this view.
      </p>
      <button
        type="button"
        onClick={reset}
        className="mt-6 rounded-lg border border-cyan-300/40 bg-cyan-500/10 px-4 py-2 text-sm font-medium text-cyan-100 hover:bg-cyan-500/20"
      >
        Retry
      </button>
    </main>
  );
}
