import Link from "next/link";

export default function HomePage() {
  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="glass rounded-2xl p-8 text-center max-w-md w-full">
        <h1 className="text-2xl font-semibold">SEDA Investor Dashboard</h1>
        <p className="text-zinc-400 mt-2">Open the dedicated investor view.</p>
        <Link
          href="/investor"
          className="inline-flex mt-6 px-4 py-2 rounded-lg bg-blue-500/80 hover:bg-blue-500 text-white text-sm font-medium"
        >
          Go to /investor
        </Link>
      </div>
    </main>
  );
}
