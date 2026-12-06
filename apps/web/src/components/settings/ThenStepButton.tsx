import { useGT } from "gt-react";

import { Button } from "../ui/button";

/** Records one more step of a key sequence in the shortcut field next to it. */
export function ThenStepButton({ onActivate }: { onActivate: () => void }) {
  const gt = useGT();
  return (
    <Button
      type="button"
      variant="ghost-muted"
      size="sm"
      // Keep the key field focused; its blur would end the step before it starts.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onActivate}
    >
      {gt({ context: "button, records one more key of a key sequence" })`then…`}
    </Button>
  );
}
