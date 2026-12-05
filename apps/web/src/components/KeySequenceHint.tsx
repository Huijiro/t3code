import { useGT } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { Fragment, useSyncExternalStore } from "react";

import { keySequenceStepLabel } from "~/keybindings";
import { readKeySequenceProgress, subscribeKeySequenceProgress } from "~/shortcuts/dispatcher";
import { Kbd } from "./ui/kbd";

/** The keys of a sequence pressed so far, while it waits for the next one. */
export function KeySequenceHint() {
  const gt = useGT();
  const progress = useSyncExternalStore(
    subscribeKeySequenceProgress,
    readKeySequenceProgress,
    () => null,
  );
  const leaderLabel = gt`Leader`;
  const steps = progress?.steps.map((step) => keySequenceStepLabel(step, leaderLabel)) ?? [];
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-6 z-100 flex justify-center px-4"
    >
      {steps.length > 0 ? (
        <div className="flex items-center gap-1.5 rounded-lg border bg-popover px-2.5 py-1.5 text-popover-foreground text-xs shadow-md">
          {steps.map((label, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a step's position is its identity; the same chord can repeat
            <Fragment key={index}>
              {index > 0 ? (
                <ArrowRightIcon aria-hidden className="size-3 text-muted-foreground" />
              ) : null}
              <Kbd variant="outline">{label}</Kbd>
            </Fragment>
          ))}
          <ArrowRightIcon aria-hidden className="size-3 text-muted-foreground" />
          <span className="text-muted-foreground">…</span>
        </div>
      ) : null}
    </div>
  );
}
