"use client";

import { type FormEvent, useEffect, useId, useState } from "react";
import { PARAGUAYAN_INSTITUTIONS } from "@/lib/finance/institutions";
import { minorUnitsToDecimal, roundMoneyDraft, roundToMinorUnits } from "@/lib/finance/personal-ledger-decimal";
import type { AccountType, PersonalAccount } from "@/lib/finance/types";
import { DateInput } from "@/components/ui/date-input";
import { MoneyInput } from "@/components/ui/money-input";
import { createClient } from "@/lib/supabase/client";

type AccountFormProps = {
  /** Existing account to edit; omit to create a new one. */
  account?: PersonalAccount;
  /** Accounts offered as the payment source of a credit card. */
  accounts?: PersonalAccount[];
  onCreated?: () => void | Promise<void>;
  onCancel?: () => void;
};

const accountKinds: { value: AccountType; label: string }[] = [
  { value: "cash", label: "Efectivo" },
  { value: "bank", label: "Cuenta disponible" },
  { value: "credit_card", label: "Tarjeta de crédito" },
];
const createdMessages: Record<AccountType, string> = { cash: "Efectivo creado.", bank: "Cuenta creada.", credit_card: "Tarjeta creada." };
const updatedMessage = "Cambios guardados.";
const inputClass = "rounded-xl border border-border bg-background px-4 py-3";

function institutionDefaults(account?: PersonalAccount) {
  const known = account && (PARAGUAYAN_INSTITUTIONS as readonly string[]).includes(account.institution);
  return { institution: !account ? "Ueno" : known ? account.institution : "Otro", other: account && !known ? account.institution : "" };
}

export function AccountForm({ account, accounts = [], onCreated, onCancel }: AccountFormProps) {
  const id = useId();
  const editing = Boolean(account);
  const initialInstitution = institutionDefaults(account);
  const [accountType, setAccountType] = useState<AccountType>(account?.accountType ?? "cash");
  const [institution, setInstitution] = useState(initialInstitution.institution);
  const [otherInstitution, setOtherInstitution] = useState(initialInstitution.other);
  const [name, setName] = useState(account?.name ?? "");
  const [accountNumber, setAccountNumber] = useState(() => {
    const number = account?.accountNumber ?? "";
    return account?.accountType === "credit_card" ? number.replace(/\D/g, "").slice(-4) : number;
  });
  const [currency, setCurrency] = useState<"PYG" | "USD">(account?.currency === "USD" ? "USD" : "PYG");
  const [openingValue, setOpeningValue] = useState("");
  const [creditLimit, setCreditLimit] = useState(account?.creditLimit ? String(account.creditLimit) : "");
  const [closingDate, setClosingDate] = useState(account?.statementClosingDate ?? "");
  const [dueDate, setDueDate] = useState(account?.paymentDueDate ?? "");
  const legacyCycle = Boolean(account?.closingDay && account.dueDay && !account.statementClosingDate && !account.paymentDueDate);
  const [paymentAccountId, setPaymentAccountId] = useState(account?.paymentAccountId ?? "");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [isOnline, setIsOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  const isCreditCard = accountType === "credit_card";
  const isCash = accountType === "cash";
  const decimals = currency === "PYG" ? 0 : 2;
  const paymentChoices = accounts.filter((candidate) => !candidate.retiredAt && candidate.accountType === "bank" && candidate.currency === currency);

  useEffect(() => {
    const updateOnlineState = () => setIsOnline(navigator.onLine !== false);
    window.addEventListener("online", updateOnlineState);
    window.addEventListener("offline", updateOnlineState);
    updateOnlineState();
    return () => {
      window.removeEventListener("online", updateOnlineState);
      window.removeEventListener("offline", updateOnlineState);
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isOnline) {
      setMessage(editing ? "Necesitás conexión para guardar los cambios" : "Necesitás conexión para crear una cuenta");
      return;
    }
    const normalizedName = name.trim();
    const normalizedInstitution = (isCash ? account?.institution ?? "Efectivo" : institution === "Otro" ? otherInstitution : institution).trim();
    const openingUnits = roundToMinorUnits(openingValue || "0", decimals);
    const maxOpeningUnits = 10n ** BigInt(12 + decimals) - 1n;
    const normalizedNumber = accountNumber.trim();
    const numericLimit = creditLimit ? Number(creditLimit) : null;
    if (!normalizedName || !normalizedInstitution || (numericLimit !== null && !Number.isFinite(numericLimit))) {
      setMessage("Completá el nombre, la entidad y el límite de crédito con datos válidos.");
      return;
    }
    if (openingUnits === null || openingUnits < 0n || openingUnits > maxOpeningUnits) {
      setMessage("Ingresá un valor inicial válido, entre cero y un importe de hasta 12 cifras enteras.");
      return;
    }
    if (isCreditCard && normalizedNumber && !/^\d{4}$/.test(normalizedNumber)) {
      setMessage("Ingresá los últimos 4 dígitos de la tarjeta o dejá el campo vacío.");
      return;
    }
    const numericOpeningValue = Number(minorUnitsToDecimal(openingUnits, decimals));
    if (isCreditCard && Boolean(closingDate) !== Boolean(dueDate)) {
      setMessage("Completá la fecha de cierre y la de vencimiento, o dejá ambas vacías.");
      return;
    }
    if (isCreditCard && closingDate && dueDate <= closingDate) {
      setMessage("La fecha de vencimiento debe ser posterior a la de cierre.");
      return;
    }

    setSaving(true);
    setMessage("");
    const client = createClient();
    const details = {
      institution: normalizedInstitution,
      name: normalizedName,
      account_number: isCash ? account?.accountNumber ?? null : normalizedNumber || null,
      ...(isCreditCard ? { credit_limit: numericLimit,
        statement_closing_date: closingDate || null,
        payment_due_date: dueDate || null,
        payment_account_id: paymentAccountId || null, } : {}),
    };

    let error;
    if (account) {
      ({ error } = await client.from("accounts").update({
        ...details,
        ...(isCash ? { institution: account.institution } : {}),
        ...(openingValue !== "" ? (isCreditCard ? { opening_debt: numericOpeningValue } : { initial_balance: numericOpeningValue }) : {}),
        updated_at: new Date().toISOString(),
      }).eq("id", account.id));
    } else {
      const { data: personalSpace, error: spaceError } = await client.from("financial_spaces").select("id").eq("kind", "personal").maybeSingle();
      if (spaceError || !personalSpace) {
        setSaving(false);
        setMessage("No encontramos tu espacio personal. Volvé a intentar.");
        return;
      }
      ({ error } = await client.from("accounts").insert({
        space_id: personalSpace.id,
        account_type: accountType,
        currency,
        ...details,
        initial_balance: isCreditCard ? 0 : numericOpeningValue,
        opening_debt: isCreditCard ? numericOpeningValue : 0,
      }));
    }
    setSaving(false);
    if (error) {
      setMessage(error.code === "23505"
        ? "Ya existe una cuenta con esos datos. Cambiá el nombre, la entidad o el número."
        : editing ? "No pudimos guardar los cambios. Revisá los datos e intentá de nuevo." : "No pudimos crear la cuenta. Revisá los datos e intentá de nuevo.");
      return;
    }

    if (!editing) {
      setName("");
      setOtherInstitution("");
      setAccountNumber("");
      setCreditLimit("");
      setClosingDate("");
      setDueDate("");
      setPaymentAccountId("");
      setOpeningValue("");
    }
    await onCreated?.();
    setMessage(editing ? updatedMessage : createdMessages[accountType]);
  }

  const succeeded = message === updatedMessage || Object.values(createdMessages).includes(message);
  const openingLabel = isCreditCard ? (editing ? "Nueva deuda inicial" : "Deuda inicial") : (editing ? "Nuevo saldo inicial" : "Saldo inicial");
  const openingHint = editing ? "Dejá el campo vacío para conservar el valor inicial. Escribí 0 para cambiarlo a cero." : "Si dejás este campo vacío, se guarda como 0.";

  function changeCurrency(next: "PYG" | "USD") {
    const nextDecimals = next === "USD" ? 2 : 0;
    setCurrency(next);
    setOpeningValue((value) => roundMoneyDraft(value, nextDecimals));
    setCreditLimit((value) => roundMoneyDraft(value, nextDecimals));
  }

  return <form className="grid gap-5 rounded-2xl border border-border bg-panel p-5 sm:p-6" onSubmit={handleSubmit}>
    <div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-signal">{editing ? "Editar" : "Nueva cuenta"}</p><h2 className="mt-2 font-serif text-2xl font-semibold">{editing ? account?.name : "Dónde guardás o debés dinero"}</h2></div>
    {editing ? null : <fieldset className="grid gap-3"><legend className="text-sm font-semibold">Tipo de cuenta</legend><div className="grid gap-2 sm:grid-cols-3">{accountKinds.map((kind) => <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-border px-3 py-3 text-sm font-semibold has-[:checked]:border-signal has-[:checked]:bg-brand-soft" key={kind.value}><input checked={accountType === kind.value} name="account-type" onChange={() => { setAccountType(kind.value); setAccountNumber(""); }} type="radio" value={kind.value} />{kind.label}</label>)}</div></fieldset>}
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="grid gap-2 text-sm font-semibold" htmlFor="account-name">Nombre<input className={inputClass} id="account-name" onChange={(event) => setName(event.target.value)} placeholder={isCreditCard ? "Ej.: Visa" : "Ej.: Efectivo"} required value={name} /></label>
      {isCash ? null : <label className="grid gap-2 text-sm font-semibold" htmlFor="account-institution">Entidad<select className={inputClass} id="account-institution" onChange={(event) => setInstitution(event.target.value)} value={institution}>{PARAGUAYAN_INSTITUTIONS.map((item) => <option key={item} value={item}>{item}</option>)}<option value="Otro">Otro</option></select></label>}
      {!isCash && institution === "Otro" ? <label className="grid gap-2 text-sm font-semibold sm:col-span-2" htmlFor="account-other-institution">Nombre de otra entidad<input className={inputClass} id="account-other-institution" onChange={(event) => setOtherInstitution(event.target.value)} placeholder="Ej.: Cooperativa local" required value={otherInstitution} /></label> : null}
      {isCash ? null : <label className="grid gap-2 text-sm font-semibold" htmlFor="account-number">
        {isCreditCard ? "Últimos 4 dígitos" : "Número de cuenta"} <span className="font-normal text-muted">(opcional)</span>
        <input
          autoComplete="off"
          className={inputClass}
          id="account-number"
          inputMode="numeric"
          maxLength={isCreditCard ? 4 : undefined}
          onChange={(event) => setAccountNumber(isCreditCard ? event.target.value.replace(/\D/g, "").slice(0, 4) : event.target.value)}
          onPaste={isCreditCard ? (event) => {
            const digits = event.clipboardData.getData("text").replace(/\D/g, "");
            if (digits.length > 4) {
              event.preventDefault();
              setAccountNumber(digits.slice(-4));
            }
          } : undefined}
          placeholder={isCreditCard ? "Ej.: 1234" : "Ej.: 1234567"}
          value={accountNumber}
        />
      </label>}
      <label className="grid gap-2 text-sm font-semibold" htmlFor="account-currency">Moneda<select className={`${inputClass} disabled:opacity-60`} disabled={editing} id="account-currency" onChange={(event) => changeCurrency(event.target.value as "PYG" | "USD")} value={currency}><option value="PYG">Guaraníes (PYG)</option><option value="USD">Dólares (USD)</option></select></label>
      <label className="grid gap-2 text-sm font-semibold" htmlFor="account-opening-value">{openingLabel}<MoneyInput aria-describedby="account-opening-hint" className={inputClass} decimals={decimals} id="account-opening-value" onChange={setOpeningValue} value={openingValue} /></label>
      {isCreditCard ? <>
        <label className="grid gap-2 text-sm font-semibold" htmlFor="account-credit-limit">Límite de crédito <span className="font-normal text-muted">(opcional)</span><MoneyInput className={inputClass} decimals={decimals} id="account-credit-limit" onChange={setCreditLimit} value={creditLimit} /></label>
        <div className="grid min-w-0 gap-2 text-sm font-semibold">
          <label htmlFor={`${id}-closing`}>Fecha de cierre <span className="font-normal text-muted">(opcional)</span></label>
          <DateInput className={inputClass} id={`${id}-closing`} onChange={setClosingDate} value={closingDate} />
        </div>
        <div className="grid min-w-0 gap-2 text-sm font-semibold">
          <label htmlFor={`${id}-due`}>Fecha de vencimiento <span className="font-normal text-muted">(opcional)</span></label>
          <DateInput className={inputClass} id={`${id}-due`} min={closingDate} onChange={setDueDate} value={dueDate} />
        </div>
        {legacyCycle ? <p className="text-xs text-muted sm:col-span-2">El calendario mensual actual se conserva si dejás ambas fechas vacías.</p> : null}
        <label className="grid gap-2 text-sm font-semibold sm:col-span-2" htmlFor="account-payment-account">Se paga desde <span className="font-normal text-muted">(opcional)</span><select className={inputClass} id="account-payment-account" onChange={(event) => setPaymentAccountId(event.target.value)} value={paymentAccountId}><option value="">Sin vincular</option>{paymentChoices.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.institution} · {candidate.name}</option>)}</select></label>
      </> : null}
    </div>
    <p className="text-xs text-muted" id="account-opening-hint">{openingHint}</p>
    {!isOnline ? <p aria-live="polite" className="text-danger">{editing ? "Necesitás conexión para guardar los cambios" : "Necesitás conexión para crear una cuenta"}</p> : null}
    {message ? <p aria-live="polite" className={succeeded ? "text-signal" : "text-danger"}>{message}</p> : null}
    <div className="flex flex-wrap gap-3">
      <button className="w-fit rounded-xl bg-brand px-5 py-3 font-semibold text-brand-foreground disabled:cursor-not-allowed disabled:opacity-70" disabled={saving || !isOnline} type="submit">{saving ? "Guardando…" : editing ? "Guardar cambios" : isCreditCard ? "Crear tarjeta" : "Crear cuenta"}</button>
      {onCancel ? <button className="rounded-xl border border-border px-5 py-3 font-semibold" disabled={saving} onClick={onCancel} type="button">Cancelar</button> : null}
    </div>
  </form>;
}
