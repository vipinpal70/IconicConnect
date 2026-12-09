"use client"

import { SidebarProvider, SidebarTrigger } from "@/src/components/ui/sidebar";
import { MillingSidebar } from "@/src/components/MillingSidebar";
import { Bell } from "lucide-react";
import { Button } from "@/src/components/ui/button";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/src/lib/utils";
import { SupportWidget } from "@/src/components/support/SupportWidget";
import { useQuery } from "@tanstack/react-query";
import { useAppLive } from "@/src/hooks/useAppLive";
import { usePollInterval } from "@/src/lib/live/client";

export function MillingLayout({ children }: { children: React.ReactNode }) {
  useAppLive(); // live bell and support updates
  const pathname = usePathname();
  const { data: unreadData } = useQuery({
    queryKey: ['notifications-unread-count'],
    queryFn: async () => {
      const res = await fetch('/api/notifications/unread-count')
      if (!res.ok) return { count: 0 }
      return res.json()
    },
    // Events refresh the bell; this is the safety net, and all there is while the live connection is down
    refetchInterval: usePollInterval(30000),
    staleTime: 25000,
  });

  const hasUnread = unreadData?.count ? unreadData.count > 0 : false;

  return (
    <SidebarProvider>
      <div className="min-h-screen flex w-full">
        <MillingSidebar />
        <div className="flex-1 flex flex-col min-w-0">
          <header className="h-16 flex items-center justify-between border-b border-border bg-white px-4 sticky top-0 z-10">
            <SidebarTrigger className="text-muted-foreground lg:hidden h-9 w-9" />
            <div className="flex items-center gap-2 ml-auto mr-2">
              <Link href="/notifications">
                <Button variant="ghost" size="icon" className="relative h-10 w-10">
                  <Bell className="h-5 w-5 text-muted-foreground" />
                  {hasUnread && (
                    <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-red-500" />
                  )}
                </Button>
              </Link>
            </div>
          </header>
          {/* Room for the floating support button; the Support page has none */}
          <main className={cn("flex-1 overflow-auto p-6 bg-white", !pathname?.startsWith("/milling/support") && "pb-24")}>{children}</main>
        </div>
      </div>
      {/* Floating support chat on every milling page (support-system.md §7b) */}
      <SupportWidget supportHref="/milling/support" />
    </SidebarProvider>
  );
}
