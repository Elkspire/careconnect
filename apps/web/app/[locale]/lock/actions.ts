"use server";

import { getTranslations } from "next-intl/server";
import { pinSchema } from "@careconnect/validation";
import type { FormResult } from "@/lib/form-result";
import { lockScreen, setLockPin, unlockScreen } from "@/lib/api/me";
import { revalidatePath } from "next/cache";

/** Choosing or changing the lock-screen PIN: typed twice, so a slip doesn't lock someone out. */
export async function setPinAction(locale: string, formData: FormData): Promise<FormResult> {
  const t = await getTranslations({ locale, namespace: "lock" });
  const pin = String(formData.get("pin") ?? "");
  if (pin !== String(formData.get("confirm") ?? "")) {
    return { status: "error", message: t("pinsDontMatch") };
  }
  const parsed = pinSchema.safeParse(pin);
  if (!parsed.success) {
    return { status: "error", message: /^\d{4}$/.test(pin) ? t("pinTooEasy") : t("pinFourDigits") };
  }
  const result = await setLockPin(parsed.data);
  if (!result.ok) {
    return { status: "error", message: t("pinTooEasy") };
  }
  revalidatePath(`/${locale}`, "layout");
  return { status: "success", message: t("pinSaved") };
}

export async function lockScreenAction(): Promise<void> {
  await lockScreen();
}

export async function unlockAction(pin: string) {
  return unlockScreen(pin);
}
