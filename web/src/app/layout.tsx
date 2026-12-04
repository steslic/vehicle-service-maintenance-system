import type { Metadata } from "next";
import "./globals.css";
import { AccessProvider } from "@/components/access-provider";

export const metadata: Metadata = {
  title: "Vehicle Service and Maintenance",
  description: "Vehicle Service and Maintenance Management System application service.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <header className="bg-slate-900 px-5 py-5 text-white sm:px-8"><div className="mx-auto max-w-7xl"><p className="text-lg font-semibold tracking-tight">Vehicle Service & Maintenance</p><p className="mt-1 text-sm text-slate-300">Shop operations workspace</p></div></header>
        <AccessProvider>{children}</AccessProvider>
      </body>
    </html>
  );
}
