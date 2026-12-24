'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const LINKS: [string, string][] = [['/', 'Results'], ['/games/', 'Games'], ['/recaps/', 'Recaps'], ['/method/', 'Method']];

export default function Nav() {
  const path = usePathname();
  const active = (href: string) => (href === '/' ? path === '/' : path.startsWith(href.slice(0, -1)) || (href === '/games/' && path.startsWith('/replay')));
  return (
    <header className="topbar">
      <Link href="/" className="brand"><span className="logo">⬢</span> Catan Clankers <span className="sub">LLMs negotiate, persuade and trade in full games of Catan</span></Link>
      <nav>{LINKS.map(([href, label]) => <Link key={href} href={href} className={active(href) ? 'active' : ''}>{label}</Link>)}</nav>
    </header>
  );
}
