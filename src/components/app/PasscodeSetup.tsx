"use client";

import { useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { toast } from "@/components/ui";
import { ApiError, sentinel } from "@/lib/store";

/** Sets or changes the approval passcode required for every approve/reject decision. */
export function PasscodeForm({ hasPasscode, onDone }: { hasPasscode: boolean; onDone?: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== confirm) return setError("The two passcodes do not match.");
    if (next.length < 6) return setError("Use at least 6 characters.");
    setBusy(true);
    try {
      await sentinel.setPasscode(next, hasPasscode ? current : undefined);
      setError(null);
      setCurrent("");
      setNext("");
      setConfirm("");
      toast(hasPasscode ? "Approval passcode changed." : "Approval passcode set.");
      onDone?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the passcode.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-3">
        {hasPasscode && (
          <div>
            <label className="label" htmlFor="pc-current">
              Current passcode
            </label>
            <input id="pc-current" type="password" autoComplete="current-password" className="field" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </div>
        )}
        <div>
          <label className="label" htmlFor="pc-next">
            {hasPasscode ? "New passcode" : "Passcode"}
          </label>
          <input id="pc-next" type="password" autoComplete="new-password" className="field" value={next} onChange={(e) => setNext(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="pc-confirm">
            Confirm
          </label>
          <input id="pc-confirm" type="password" autoComplete="new-password" className="field" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
      </div>
      {error && (
        <p className="text-sm text-deny" role="alert">
          {error}
        </p>
      )}
      <button className="btn btn-primary btn-sm" disabled={busy || !next || !confirm || (hasPasscode && !current)}>
        <KeyRound className="h-3.5 w-3.5" aria-hidden /> {busy ? "Saving…" : hasPasscode ? "Change passcode" : "Set passcode"}
      </button>
    </form>
  );
}
