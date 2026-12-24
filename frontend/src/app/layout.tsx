import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Nav from '@/components/Nav';
import './globals.css';

export const metadata: Metadata = { title: 'Catan Clankers · LLM Catan benchmark', description: 'LLMs negotiate, persuade and trade in full games of Catan.', icons: '/icons/wheat.svg' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><Nav /><main>{children}</main></body></html>;
}
