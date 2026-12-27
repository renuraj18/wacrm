"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  RETRY_DEFAULTS,
  RETRY_LIMITS,
  passCapacity,
  type RetryOptions,
} from "@/lib/whatsapp/broadcast-retry-policy";

interface RetryFailedDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  failedCount: number;
  submitting: boolean;
  onConfirm: (options: RetryOptions) => void;
}

/**
 * Options for "Retry failed": how many, how fast, how often per number,
 * and how long to wait between retries. Retrying everything at full
 * speed is what trips Meta's rate limit (#130429).
 */
export function RetryFailedDialog({
  open,
  onOpenChange,
  failedCount,
  submitting,
  onConfirm,
}: RetryFailedDialogProps) {
  const t = useTranslations("Broadcasts.detail.retryDialog");
  const [options, setOptions] = useState<RetryOptions>(RETRY_DEFAULTS);

  const setNumber = (key: keyof Omit<RetryOptions, "skipPermanent">) =>
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = Number(e.target.value);
      const { min, max } = RETRY_LIMITS[key];
      setOptions((o) => ({
        ...o,
        [key]: Number.isFinite(raw) ? Math.min(max, Math.max(min, Math.round(raw))) : o[key],
      }));
    };

  const capacity = passCapacity(options.perMinute);
  const thisRound = Math.min(failedCount, options.maxRecipients, capacity);
  const minutes = Math.max(1, Math.ceil(thisRound / options.perMinute));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-popover sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">{t("title")}</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            {t("description", { count: failedCount })}
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3">
          <Field
            id="retry-max"
            label={t("maxRecipients")}
            hint={t("maxRecipientsHint")}
            value={options.maxRecipients}
            min={RETRY_LIMITS.maxRecipients.min}
            max={RETRY_LIMITS.maxRecipients.max}
            onChange={setNumber("maxRecipients")}
          />
          <Field
            id="retry-pace"
            label={t("perMinute")}
            hint={t("perMinuteHint")}
            value={options.perMinute}
            min={RETRY_LIMITS.perMinute.min}
            max={RETRY_LIMITS.perMinute.max}
            onChange={setNumber("perMinute")}
          />
          <Field
            id="retry-cap"
            label={t("maxRetries")}
            hint={t("maxRetriesHint")}
            value={options.maxRetries}
            min={RETRY_LIMITS.maxRetries.min}
            max={RETRY_LIMITS.maxRetries.max}
            onChange={setNumber("maxRetries")}
          />
          <Field
            id="retry-cooldown"
            label={t("cooldown")}
            hint={t("cooldownHint")}
            value={options.cooldownMinutes}
            min={RETRY_LIMITS.cooldownMinutes.min}
            max={RETRY_LIMITS.cooldownMinutes.max}
            onChange={setNumber("cooldownMinutes")}
          />
        </div>

        <label className="flex items-start gap-2 text-sm text-foreground">
          <Checkbox
            checked={options.skipPermanent}
            onCheckedChange={(v) => setOptions((o) => ({ ...o, skipPermanent: v === true }))}
            className="mt-0.5"
          />
          <span>
            {t("skipPermanent")}
            <span className="block text-xs text-muted-foreground">{t("skipPermanentHint")}</span>
          </span>
        </label>

        <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
          {t("summary", { count: thisRound, minutes })}
          {options.maxRecipients > capacity && ` ${t("capacityNote", { capacity })}`}
        </p>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            {t("cancel")}
          </Button>
          <Button onClick={() => onConfirm(options)} disabled={submitting || thisRound === 0}>
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" />
            )}
            {t("confirm", { count: thisRound })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({
  id,
  label,
  hint,
  value,
  min,
  max,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={value}
        onChange={onChange}
        className="h-8"
      />
      <p className="text-[11px] leading-tight text-muted-foreground">{hint}</p>
    </div>
  );
}
