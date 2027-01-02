import { signOut } from "./login/actions";
import { hasSession } from "@/lib/dwo/session";
import { authRequired } from "@/lib/dwo/auth";
import type { Metadata } from "next";
import TopNavigation from "@/components/dwo/TopNavigation";
import "./globals.css";
import DataSourceSelector from "@/components/dwo/DataSourceSelector";
import { getRequestDataSource } from "@/lib/dwo/requestDataSource";

export const metadata: Metadata = {
  title: "DW Run Observatory",
  description: "Read-only historical view of DW SuperApps run projections (DWO v2).",
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <div className="min-h-screen">
          {/*
            Navigation is owned by TopNavigation (which uses next/link).
            This layout previously carried its own parallel header built from
            raw <a href> tags — a second nav that drifted, and a TECH_SPEC §15
            violation ("no raw anchor navigation remains where Next Link/router
            semantics are expected"). Dev-only routes are still reachable, but
            they are rendered by TopNavigation outside the primary product nav.
          */}
          <TopNavigation subtitle="read-only historical projection (DWO v2, fail-closed)" />
          <div className="mx-auto max-w-5xl px-6">
            <DataSourceSelector source={getRequestDataSource()} fixtureAllowed={process.env.NODE_ENV !== 'production'} />
          </div>
          {authRequired() && await hasSession() && (
            <form action={signOut} className="mx-auto max-w-5xl px-6 text-right">
              <button type="submit" className="underline">Sign out</button>
            </form>
          )}
          <main className="mx-auto max-w-5xl px-6 py-6">{children}</main>
        </div>
      </body>
    </html>
  );
}