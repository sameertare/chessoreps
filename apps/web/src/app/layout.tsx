import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ChessOpreps — Opening Repertoire Trainer",
  description: "Neuro-symbolic chess opening practice with FSRS spaced repetition",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
