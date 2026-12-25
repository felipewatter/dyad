import { useState, useEffect } from "react";
import { ipc } from "@/ipc/types";
import { Button } from "@/components/ui/button";
import type { PublishRecord } from "@/ipc/types/vercel";

const labels = {
  queued: "Approved and scheduled",
  checking: "Rechecking the approved version",
  sending: "Contacting Vercel",
  locating: "Confirmation delayed. Checking Vercel without resubmitting.",
  submitted: "Submitted. Waiting for the build result.",
  building: "Build in progress",
  ready: "Production build ready",
  failed: "Build failed. Review Vercel before taking further action.",
  stopped: "Build cancelled by provider",
  held: "On hold. Review before scheduling again.",
  uncertain: "Result unknown. Check Vercel. No automatic retry.",
  cancelled: "Cancelled",
};
export function ScheduledPublish({
  appId,
  linked,
}: {
  appId: number;
  linked: boolean;
}) {
  const [time, setTime] = useState("");
  const [job, setJob] = useState<PublishRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const active =
    !!job && ["queued", "checking", "sending"].includes(job.status);
  const polling =
    active ||
    job?.status === "locating" ||
    Boolean(job?.deployment && ["submitted", "building"].includes(job.status));
  useEffect(() => {
    if (busy) return;
    let current = true;
    async function read() {
      try {
        const result = await ipc.vercel.scheduledPublish({
          appId,
          action: "status",
        });
        if (current) setJob(result);
      } catch {
        if (current) setError(true);
      }
    }
    void read();
    const timer = polling ? setInterval(() => void read(), 4000) : undefined;
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [appId, busy, polling]);
  async function change(cancel: boolean, mode?: "hold" | "resume") {
    setBusy(true);
    setError(false);
    try {
      setJob(
        await ipc.vercel.scheduledPublish(
          mode === "hold" && job
            ? { action: "hold", appId, id: job.id }
            : mode === "resume" && job
              ? {
                  action: "resume",
                  appId,
                  id: job.id,
                  due: new Date(time).getTime(),
                }
              : cancel && job
                ? { appId, action: "cancel", id: job.id }
                : job?.status === "queued"
                  ? {
                      appId,
                      action: "replace",
                      id: job.id,
                      due: new Date(time).getTime(),
                    }
                  : {
                      appId,
                      action: "schedule",
                      due: new Date(time).getTime(),
                    },
        ),
      );
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  if (!linked && !job) return null;
  return (
    <section className="space-y-2 rounded-lg border p-4">
      <h3 className="font-medium">Automatic production release</h3>
      <p className="text-sm text-muted-foreground">
        Separate from review reminders. Requires a synced GitHub version,
        successful checks and an existing root-level Vercel production project
        with Git deployments explicitly disabled in vercel.json. Keep Dyad open.
        You can allow one exact release after restart when secure storage is
        available. A delay of 15 minutes puts the release on hold. Build status
        is checked for up to one hour.
      </p>
      {job && (
        <p role="status">
          {job.project} · {job.sha.slice(0, 10)} ·{" "}
          {new Date(job.due).toLocaleString()} · {labels[job.status]}
          {job.restart &&
            job.status === "queued" &&
            " · Approved across restarts on this device"}
          {job.deployment && " · " + job.deployment}
        </p>
      )}
      {active && job.status !== "sending" && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void change(true)}
        >
          Cancel automatic release
        </Button>
      )}
      {job?.status === "queued" && (
        <Button
          disabled={busy}
          variant="outline"
          onClick={() => void change(false, "hold")}
        >
          Hold automatic release
        </Button>
      )}
      {job?.status === "held" && job.binding && linked && (
        <p>
          Choose a new time below. Resume requires the same verified version and
          destination plus new approval. Schedule a separate release if either
          changed.
        </p>
      )}
      {linked && (!active || job?.status === "queued") && (
        <>
          {job?.status === "queued" && (
            <p>
              Review pauses the pending release. If you decline or the check
              fails, it stays scheduled unless its time passed during review. A
              missed release is put on hold.
            </p>
          )}
          <label className="block text-sm">
            Release within seven days (
            {Intl.DateTimeFormat().resolvedOptions().timeZone}){" "}
            <input
              type="datetime-local"
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
          </label>
          {job?.status === "held" && job.binding && (
            <Button
              variant="outline"
              disabled={!time || busy}
              onClick={() => void change(false, "resume")}
            >
              Recheck and resume held version
            </Button>
          )}
          <Button
            variant="outline"
            disabled={!time || busy}
            onClick={() => void change(false)}
          >
            {job?.status === "queued"
              ? "Review replacement release"
              : "Verify and review automatic release"}
          </Button>
        </>
      )}
      {error && (
        <p role="alert">
          Could not confirm the schedule. Check the time, current GitHub checks
          and Vercel production history before retrying.
        </p>
      )}
    </section>
  );
}
