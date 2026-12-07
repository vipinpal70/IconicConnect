"use client"

import { SidebarProvider, SidebarTrigger } from "@/src/components/ui/sidebar";
import { SubSidebar } from "@/src/components/SubSidebar";
import { Bell } from "lucide-react";
import { Button } from "@/src/components/ui/button";
import Link from "next/link";
import { useSidebarBadges } from "@/src/hooks/useSidebarBadges";
import { useAppLive } from "@/src/hooks/useAppLive";

export function SubLayout({ children }: { children: React.ReactNode }) {
  // Shares the sidebar's single /api/sidebar-badges poll instead of running a second one.
  useAppLive(); // live bell and dots
  const { badges } = useSidebarBadges();
  const hasUnread = Boolean(badges.notifications);

  return (
    <SidebarProvider>
      <div className="min-h-screen flex w-full">
        <SubSidebar />
        <div className="flex-1 flex flex-col min-w-0">
          <header className="h-14 flex items-center justify-between border-b border-border bg-card px-4 sticky top-0 z-10">
            <SidebarTrigger className="text-muted-foreground" />
            <div className="flex items-center gap-2 mr-2">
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
          <main className="flex-1 overflow-auto p-6 bg-background">
            {children}
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}
