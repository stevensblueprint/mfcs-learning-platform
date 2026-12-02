"use client";

import Link from "next/link";
import { useEffect, useSyncExternalStore } from "react";
import {
  getSessionSnapshot,
  logout,
  refreshSession,
  subscribeToSession,
} from "@/lib/client-session";
import { usePathname, useRouter } from "next/navigation";
import BrandLogo from "./BrandLogo";
import styles from "./Header.module.css";

const navigation = [
  { href: "/", label: "Home" },
  { href: "/login", label: "Login" },
  { href: "/support", label: "Contact Support" },
];

export default function Header() {
  const pathname = usePathname();
  const router = useRouter();
  const session = useSyncExternalStore(
    subscribeToSession,
    getSessionSnapshot,
    () => null,
  );
  useEffect(() => {
    void refreshSession().catch(() => {});
  }, [pathname]);

  return (
    <header className={styles.supportHeader}>
      <Link href="/" aria-label="MFCS home" className={styles.logo}>
        <BrandLogo />
      </Link>

      <nav aria-label="Main navigation" className={styles.navigation}>
        {navigation
          .filter((item) => !session || item.href !== "/login")
          .map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              aria-current={pathname === href ? "page" : undefined}
            >
              {label}
            </Link>
          ))}
        {session && (
          <Link
            href="/lessons"
            aria-current={
              pathname === "/lessons" || pathname === "/dashboard"
                ? "page"
                : undefined
            }
          >
            Lessons
          </Link>
        )}
        {session && (
          <button
            className={styles.logoutButton}
            onClick={async () => {
              await logout();
              router.replace("/login");
            }}
          >
            Log out
          </button>
        )}
      </nav>
    </header>
  );
}
