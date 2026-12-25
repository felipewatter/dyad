import { useMutation } from "@tanstack/react-query";
import { ipc } from "@/ipc/types";
import { SETTING_IDS } from "@/lib/settingsSearchIndex";
import { Button } from "../ui/button";

const labels = {
  verified: "Checksum matches",
  mismatch: "Checksum mismatch",
  omitted: "Not included",
  unavailable: "Unable to verify",
};
export function BackupReview() {
  const review = useMutation({
    mutationFn: () => ipc.settings.reviewBackups(),
    retry: false,
  });
  const result = review.data;
  return (
    <section id={SETTING_IDS.backupReview} className="space-y-2 text-sm">
      <h3 className="font-medium">Review local backups</h3>
      <p>
        Check saved settings and database files against their original
        checksums. Project folders are separate. This does not restore files or
        test database recovery.
      </p>
      <Button
        variant="outline"
        disabled={review.isPending}
        onClick={() => review.mutate()}
      >
        {review.isPending ? "Checking backups…" : "Check backups"}
      </Button>
      <div role="status">
        {(review.isError || result?.available === false) && (
          <p>
            Backup folder unavailable. No conclusion about your data can be
            drawn.
          </p>
        )}
        {result?.available && result.rows.length === 0 && (
          <p>No local backup folders found.</p>
        )}
        {result?.limited && <p>Only 20 backup folders were checked.</p>}
        {result?.rows.map((r, i) => (
          <div className="my-2 rounded border p-2" key={i}>
            <strong>
              {r.timestamp
                ? new Date(r.timestamp).toLocaleString()
                : "Unreadable backup details"}
            </strong>
            <p>Settings · {labels[r.settings]}</p>
            <p>Database · {labels[r.database]}</p>
          </div>
        ))}
        {result?.rows.some((r) =>
          [r.database, r.settings].some(
            (status) => status === "mismatch" || status === "unavailable",
          ),
        ) && (
          <p>
            Keep the original files and all backup copies. Ask for recovery help
            before resetting Dyad. Do not post your settings or database
            publicly.
          </p>
        )}
      </div>
    </section>
  );
}
