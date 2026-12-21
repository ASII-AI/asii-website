export default function Loading() {
  return (
    <main
      aria-busy="true"
      aria-live="polite"
      className="mx-auto flex min-h-[50vh] max-w-4xl items-center justify-center px-4 py-16 text-sm text-blue-100/70"
    >
      Loading ASII workspace…
    </main>
  );
}
