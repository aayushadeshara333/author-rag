import type { Metadata, Viewport } from 'next';
import { Hanken_Grotesk, JetBrains_Mono, Literata } from 'next/font/google';
import './globals.css';

const hankenGrotesk = Hanken_Grotesk({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
});

const literata = Literata({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-serif',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono',
});

export const metadata: Metadata = {
  title: 'AuthorGPT — Grounded Book Research Desk',
  description:
    'Upload book PDFs, index them with structure-aware chunking and hybrid pgvector retrieval, and ask grounded questions with exact page citations.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${hankenGrotesk.variable} ${literata.variable} ${jetbrainsMono.variable}`}
    >
      <body className="h-dvh antialiased overflow-hidden">{children}</body>
    </html>
  );
}
