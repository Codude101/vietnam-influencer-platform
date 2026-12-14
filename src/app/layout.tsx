import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "VN Sports Nutrition • Micro-Influencer Commerce & Incentive Platform",
  description:
    "Mobile-first, auditable retail-sales affiliate & incentive platform for Vietnam sports nutrition (HYDRA 0, ENERGY 40, ENDURA 80, SALT+).",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi">
      <body className="min-h-screen bg-slate-50 text-slate-900">{children}</body>
    </html>
  );
}
