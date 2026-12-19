import type { Metadata, Viewport } from 'next';
import { Bricolage_Grotesque, Inter, JetBrains_Mono, Newsreader } from 'next/font/google';
import { GlobalModalsHost } from '@/components/modals';
import './globals.css';

const sans = Inter({ subsets: ['latin'], variable: '--font-sans', display: 'swap' });
const display = Newsreader({
  subsets: ['latin'],
  variable: '--font-display',
  display: 'swap',
  style: ['normal', 'italic'],
  axes: ['opsz'],
});
const heading = Bricolage_Grotesque({
  subsets: ['latin'],
  variable: '--font-heading',
  axes: ['opsz'],
  display: 'swap',
});
const mono = JetBrains_Mono({ subsets: ['latin'], variable: '--font-mono', display: 'swap' });

export const metadata: Metadata = {
  title: {
    default: 'SignalSpec — Build what your customers keep asking for',
    template: '%s · SignalSpec',
  },
  description:
    'SignalSpec reads your customer feedback alongside your code, tells you which problem to solve next, and writes the spec your coding agent needs to ship it.',
};

export const viewport: Viewport = {
  themeColor: '#F7F6F3',
  colorScheme: 'light',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${sans.variable} ${display.variable} ${heading.variable} ${mono.variable}`}>
      <body>
        {children}
        <GlobalModalsHost />
      </body>
    </html>
  );
}
