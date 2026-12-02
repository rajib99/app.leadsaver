"use client";

import { useEffect, useState } from "react";

const LABEL: Record<string, string> = {
  created: "Created", initializing: "Starting...", qr_ready: "Waiting for QR scan", authenticating: "Connecting...",
  ready: "Connected", disconnected: "Disconnected", action_required: "Action needed on the phone", failed: "Failed",
};

export function LiveStatus() {
  const [state, setState] = useState<{ status: string | null; reachable?: boolean; qr: string | null } | null>(null);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      const res = await fetch("/api/admin/whatsapp/qr", { cache: "no-store" });
      if (!stop && res.ok) setState(await res.json());
    };
    void load();
    const t = setInterval(() => void load(), 3000);
    return () => { stop = true; clearInterval(t); };
  }, []);

  if (!state) return <p className="text-muted-foreground">Checking status...</p>;
  if (state.reachable === false) return <p role="alert">OpenWA is not running. Run <code>pnpm openwa</code> in a terminal.</p>;
  return (
    <div className="flex flex-col gap-3">
      <p>Status: <strong>{state.status ? (LABEL[state.status] ?? state.status) : "No session"}</strong></p>
      {state.qr && (
        <div className="flex flex-col gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={state.qr} alt="QR code to link WhatsApp" className="aspect-square w-64 max-w-full rounded-md bg-white p-2" />
          <p className="text-sm text-muted-foreground">On the business phone: WhatsApp → Linked devices → Link a device, then scan this QR code.</p>
        </div>
      )}
    </div>
  );
}
