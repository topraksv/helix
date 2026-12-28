import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import * as DocumentPicker from "expo-document-picker";
import CalendarPlus from "lucide-react-native/icons/calendar-plus";
import ChartNoAxesCombined from "lucide-react-native/icons/chart-no-axes-combined";
import FileSpreadsheet from "lucide-react-native/icons/file-spreadsheet";
import FileUp from "lucide-react-native/icons/file-up";
import LayoutGrid from "lucide-react-native/icons/layout-grid";
import Pencil from "lucide-react-native/icons/pencil";
import Scale from "lucide-react-native/icons/scale";
import Trash from "lucide-react-native/icons/trash";
import Users from "lucide-react-native/icons/users";
import Zap from "lucide-react-native/icons/zap";
import WalletCards from "lucide-react-native/icons/wallet-cards";
import { finalizeOnboarding, hasImportedData, seedWorkspace, TEMPLATE_CATEGORIES, TEMPLATE_EXTRA_CATEGORIES, type TemplateCategory } from "../../data/repo";
import { importBundle } from "../../services/export-import";
import { MAX_BACKUP_BYTES, parseExportBundleText } from "../../services/backup-validation";
import { useSession } from "../../kit/auth/session";
import { useSettingsMapState } from "../../data/hooks";
import { combineLiveStates } from "../../data/live-state";
import { isMonthDay, monthKeyOf, todayISO } from "../../domain/calendar";
import { remapDraftOwnerIndex } from "../../domain/onboarding";
import { PAYMENT_SOURCE_TYPES, type PaymentSourceType } from "../../domain/types";
import { tr } from "../../i18n/tr";
import { INPUT_LIMITS } from "../../domain/input";
import { Chips } from "../../kit/ui/tiles";
import { Body, Button, Card, DataGateScreen, DataStateNotice, Divider, FieldLabel, IconButton, InlineEditRow, ListRow, MoneyField, MonthStepper, Notice, PanelHeader, QuickAddRow, Row, Screen, SectionHeader, SelectionGrid, TextField } from "../../ui/components";
import { scheduleSync } from "../../sync/engine";
import { BrandMark } from "../../ui/brand";
import { circle, density, iconSize, iconStroke, spacing, type, useTheme, weight } from "../../ui/theme";
import { useOperationGuard } from "../../ui/operation-guard";
import { readPickedText } from "../../kit/services/picked-file";
import { monthDayLabel } from "../../ui/month-day-field";
import { CardCycleFields, cardCycleError } from "../../ui/card-cycle-fields";
import { useDirtyExitGuard } from "../../kit/ui/dirty-exit";
import { userMessage } from "../../kit/domain/user-error";
import { devError } from "../../services/logger";
import { restoreWithoutNegativeBalanceHint } from "../../ui/negative-balance-hint";
import { appError } from "../../kit/ui/dialog";

const SOURCE_TYPES = PAYMENT_SOURCE_TYPES.map((id) => ({ id, name: tr.sources[id] }));
const ALL_TEMPLATES: TemplateCategory[] = [...TEMPLATE_CATEGORIES, ...TEMPLATE_EXTRA_CATEGORIES];
// The extras stay offered, unticked: a quick start opens with the eleven most people use.
const DEFAULT_TEMPLATES = TEMPLATE_CATEGORIES.map((category) => category.name);
const templateLabel = (c: TemplateCategory) => `${c.icon ?? ""} ${c.name}`.trim();

interface DraftSource {
  name: string;
  type: PaymentSourceType;
  personIndex: number;
  statementDay: number | null;
  dueDay: number | null;
}

type HistoryChoice = "manual" | "excel" | "json";

/** The mark, the welcome and what is ahead, which the page wears before its data lands too. */
function Welcome() {
  const { palette } = useTheme();
  return (
    <Row style={{ marginBottom: spacing.lg }}>
      <BrandMark height={44} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text accessibilityRole="header" aria-level={1} style={[type.title, { color: palette.textStrong }]}>{tr.onboarding.welcome}</Text>
        <Body muted>{tr.onboarding.intro}</Body>
      </View>
    </Row>
  );
}

function OnboardingJourney() {
  const { palette } = useTheme();
  const steps = [
    { icon: WalletCards, label: tr.onboarding.journeySetup },
    { icon: FileSpreadsheet, label: tr.onboarding.journeyImport },
    { icon: ChartNoAxesCombined, label: tr.onboarding.journeyFollow },
  ];
  return (
    <Card>
      <View accessible accessibilityRole="image" accessibilityLabel={steps.map((step) => step.label).join(", ")} style={{ flexDirection: "row", alignItems: "flex-start" }}>
        {steps.map(({ icon: Icon, label }, index) => (
          <React.Fragment key={label}>
            <View style={{ flex: 1, minWidth: 0, alignItems: "center", gap: spacing.xs }}>
              <View style={{ width: JOURNEY_MARK, height: JOURNEY_MARK, borderRadius: circle(JOURNEY_MARK), backgroundColor: palette.primarySoft, alignItems: "center", justifyContent: "center" }}>
                <Icon accessible={false} size={iconSize.tile} color={palette.accentText} strokeWidth={iconStroke.quiet} />
              </View>
              <Text style={[type.small, { color: palette.text, fontWeight: weight.semibold, textAlign: "center" }]}>{label}</Text>
            </View>
            {index < steps.length - 1 ? <View style={{ width: spacing.lg, height: 1, marginTop: JOURNEY_MARK / 2, backgroundColor: palette.border }} /> : null}
          </React.Fragment>
        ))}
      </View>
    </Card>
  );
}

const JOURNEY_MARK = 44;

/** The people a new workspace starts with; the first is the account holder. */
function usePersonDrafts(onRemoved: (index: number) => void) {
  const [persons, setPersons] = useState<string[]>([tr.onboarding.me]);
  const [newPerson, setNewPerson] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  // Buttons stay live: an empty name is marked under its field instead.
  const [attempted, setAttempted] = useState<"add" | "edit" | null>(null);
  return {
    persons, newPerson, setNewPerson, editing, editName, setEditName, attempted,
    dirty: JSON.stringify(persons) !== JSON.stringify([tr.onboarding.me]) || newPerson.trim() !== "" || (editing != null && editName.trim() !== (persons[editing] ?? "")),
    add: () => {
      if (!newPerson.trim()) return setAttempted("add");
      setPersons([...persons, newPerson.trim()]);
      setNewPerson("");
      setAttempted(null);
    },
    startEdit: (index: number) => {
      setAttempted(null);
      setEditing(index);
      setEditName(persons[index] ?? "");
    },
    cancelEdit: () => setEditing(null),
    saveEdit: () => {
      if (!editName.trim()) return setAttempted("edit");
      setAttempted(null);
      setPersons(persons.map((name, index) => (index === editing ? editName.trim() : name)));
      setEditing(null);
    },
    remove: (removed: number) => {
      setPersons((current) => current.filter((_, index) => index !== removed));
      onRemoved(removed);
      setEditing((current) => (current == null || current < removed ? current : current === removed ? null : current - 1));
    },
  };
}

const EMPTY_SOURCE_FORM = { name: "", type: "credit_card" as PaymentSourceType, personIndex: 0, statementDay: "", dueDay: "" };

/** The payment sources a new workspace starts with, and the form that adds or edits one. */
function useSourceDrafts() {
  const [sources, setSources] = useState<DraftSource[]>([]);
  const [form, setForm] = useState(EMPTY_SOURCE_FORM);
  const [editing, setEditing] = useState<number | null>(null);
  const [attempted, setAttempted] = useState(false);
  const onCard = form.type === "credit_card";
  // The same rule the settings editor applies: a card created here must be one that screen can reopen.
  const valid = form.name.trim() !== "" && (!onCard || ([form.statementDay, form.dueDay].every(isMonthDay) && cardCycleError(Number(form.statementDay), Number(form.dueDay)) === null));
  const reset = () => {
    setForm(EMPTY_SOURCE_FORM);
    setEditing(null);
    setAttempted(false);
  };
  return {
    sources, form, editing, reset, attempted,
    patch: (next: Partial<typeof EMPTY_SOURCE_FORM>) => setForm((current) => ({ ...current, ...next })),
    dirty: sources.length > 0 || editing != null || JSON.stringify({ ...form, name: form.name.trim(), statementDay: form.statementDay.trim(), dueDay: form.dueDay.trim() }) !== JSON.stringify(EMPTY_SOURCE_FORM),
    submit: () => {
      if (!valid) return setAttempted(true);
      const draft: DraftSource = {
        name: form.name.trim(),
        type: form.type,
        personIndex: form.personIndex,
        statementDay: onCard ? Number(form.statementDay) : null,
        dueDay: onCard ? Number(form.dueDay) : null,
      };
      setSources((current) => (editing != null ? current.map((source, index) => (index === editing ? draft : source)) : [...current, draft]));
      reset();
    },
    edit: (index: number, personCount: number) => {
      const source = sources[index];
      if (!source) return;
      setForm({
        name: source.name,
        type: source.type,
        personIndex: Math.min(source.personIndex, personCount - 1),
        statementDay: source.statementDay == null ? "" : String(source.statementDay),
        dueDay: source.dueDay == null ? "" : String(source.dueDay),
      });
      setEditing(index);
    },
    remove: (index: number) => {
      setSources(sources.filter((_, other) => other !== index));
      if (editing === index) reset();
    },
    /** A removed person's sources move to whoever takes their place in the list. */
    personRemoved: (removed: number) => {
      setSources((current) => current.map((source) => ({ ...source, personIndex: remapDraftOwnerIndex(source.personIndex, removed) })));
      setForm((current) => ({ ...current, personIndex: remapDraftOwnerIndex(current.personIndex, removed) }));
    },
  };
}

type PersonDrafts = ReturnType<typeof usePersonDrafts>;
type SourceDrafts = ReturnType<typeof useSourceDrafts>;

function TemplateStep({ selected, onSelected, hasImport }: { selected: string[]; onSelected: (next: string[]) => void; hasImport: boolean }) {
  return (
    <Card>
      <PanelHeader icon={LayoutGrid} title={`1 · ${tr.onboarding.templateTitle}`} description={hasImport ? tr.onboarding.importedTemplateNote : tr.onboarding.templateHint} />
      <Row gap={spacing.sm} style={{ marginBottom: spacing.sm }}>
        <Button label={tr.common.selectAll} variant="ghost" size="sm" disabled={selected.length === ALL_TEMPLATES.length} onPress={() => onSelected(ALL_TEMPLATES.map((c) => c.name))} />
        <Button label={tr.common.clearAll} variant="ghost" size="sm" disabled={selected.length === 0} onPress={() => onSelected([])} />
      </Row>
      <SelectionGrid
        options={ALL_TEMPLATES.map((c) => ({ value: c.name, label: templateLabel(c) }))}
        values={selected}
        onToggle={(name) => onSelected(selected.includes(name) ? selected.filter((x) => x !== name) : [...selected, name])}
        searchable
      />
      {selected.length === 0 ? <Body muted style={type.small}>{tr.onboarding.templateBlankNote}</Body> : null}
    </Card>
  );
}

/** What an added row of a step offers: its edit, and its delete unless it has to stay. */
function DraftActions({ name, onEdit, onRemove }: { name: string; onEdit: () => void; onRemove?: () => void }) {
  return (
    <Row gap={spacing.xs}>
      <IconButton icon={Pencil} label={`${tr.common.edit} · ${name}`} onPress={onEdit} />
      {onRemove ? <IconButton icon={Trash} tone="danger" label={`${tr.common.delete} · ${name}`} onPress={onRemove} /> : null}
    </Row>
  );
}

function PersonsStep({ drafts }: { drafts: PersonDrafts }) {
  return (
    <Card>
      <PanelHeader icon={Users} title={`3 · ${tr.onboarding.personsTitle}`} description={tr.onboarding.personsHint} />
      {drafts.persons.map((name, i) =>
        drafts.editing === i ? (
          <InlineEditRow
            key={`edit-${i}`}
            field={(
              <TextField
                accessibilityLabel={`${tr.common.edit} · ${tr.onboarding.addPerson}`}
                value={drafts.editName}
                onChangeText={drafts.setEditName}
                maxLength={INPUT_LIMITS.text}
                autoFocus
                error={drafts.attempted === "edit" && !drafts.editName.trim() ? tr.required.name : null}
              />
            )}
            onCancel={drafts.cancelEdit}
            onSave={drafts.saveEdit}
          />
        ) : (
          <ListRow
            key={`${name}-${i}`}
            title={i === 0 ? `${name} · ${tr.persons.selfBadge}` : name}
            right={<DraftActions name={name} onEdit={() => drafts.startEdit(i)} onRemove={i > 0 ? () => drafts.remove(i) : undefined} />}
          />
        ),
      )}
      <Divider />
      <QuickAddRow
        label={tr.onboarding.addPerson}
        value={drafts.newPerson}
        onChangeText={drafts.setNewPerson}
        onSubmitEditing={drafts.add}
        maxLength={INPUT_LIMITS.text}
        examples={tr.placeholders.person}
        error={drafts.attempted === "add" && !drafts.newPerson.trim() ? tr.required.name : null}
      >
        <Button label={tr.common.add} variant="secondary" onPress={drafts.add} />
      </QuickAddRow>
    </Card>
  );
}

/** "Bonus Kart · Kredi Kartı · 15/25 · Ayşe": what a source is, and whose once there is a choice. */
function sourceLine(source: DraftSource, persons: string[]): string {
  return [
    SOURCE_TYPES.find((option) => option.id === source.type)?.name,
    source.type === "credit_card" && source.statementDay != null && source.dueDay != null ? `${monthDayLabel(source.statementDay)}/${monthDayLabel(source.dueDay)}` : null,
    persons.length > 1 ? persons[source.personIndex] ?? persons[0] : null,
  ].filter(Boolean).join(" · ");
}

function SourcesStep({ drafts, persons }: { drafts: SourceDrafts; persons: string[] }) {
  const { form } = drafts;
  return (
    <Card>
      <PanelHeader icon={WalletCards} title={`4 · ${tr.onboarding.sourcesTitle}`} description={tr.onboarding.sourcesHint} />
      {drafts.sources.map((source, i) => (
        <ListRow
          key={`${source.name}-${i}`}
          title={source.name}
          subtitle={sourceLine(source, persons)}
          right={<DraftActions name={source.name} onEdit={() => drafts.edit(i, persons.length)} onRemove={() => drafts.remove(i)} />}
        />
      ))}
      {drafts.sources.length > 0 ? <Divider /> : null}
      <TextField
        label={tr.onboarding.sourceName}
        value={form.name}
        onChangeText={(name) => drafts.patch({ name })}
        maxLength={INPUT_LIMITS.text}
        examples={tr.placeholders.source}
        error={drafts.attempted && !form.name.trim() ? tr.required.name : null}
        style={{ marginBottom: spacing.sm }}
      />
      <Chips label={tr.onboarding.sourcesTitle} options={SOURCE_TYPES} chosen={form.type} onChoose={(type) => drafts.patch({ type })} />
      {form.type === "credit_card" ? (
        <CardCycleFields
          statementDayValue={form.statementDay}
          dueDayValue={form.dueDay}
          onStatementDayChange={(statementDay) => drafts.patch({ statementDay })}
          onDueDayChange={(dueDay) => drafts.patch({ dueDay })}
          attempted={drafts.attempted}
        />
      ) : null}
      {persons.length > 1 ? (
        <>
          <FieldLabel>{tr.sources.owner}</FieldLabel>
          <Chips label={tr.sources.owner} options={persons.map((name, id) => ({ id, name }))} chosen={form.personIndex} onChoose={(personIndex) => drafts.patch({ personIndex })} />
        </>
      ) : null}
      <Row>
        {drafts.editing != null ? <Button label={tr.common.cancel} variant="ghost" onPress={drafts.reset} /> : null}
        <View style={{ flex: 1 }}>
          <Button label={drafts.editing != null ? tr.onboarding.updateSource : tr.common.add} variant="secondary" onPress={drafts.submit} />
        </View>
      </Row>
    </Card>
  );
}

function HistoryImportRows({ onOpen, manual }: { onOpen: (choice: HistoryChoice) => void; manual: boolean }) {
  return (
    <>
      {manual ? <ListRow icon={CalendarPlus} title={tr.onboarding.historyManual} subtitle={tr.onboarding.historyManualDesc} chevron onPress={() => onOpen("manual")} /> : null}
      <ListRow icon={FileSpreadsheet} title={tr.onboarding.historyExcel} subtitle={tr.onboarding.historyExcelDesc} chevron onPress={() => onOpen("excel")} />
      <ListRow icon={FileUp} title={tr.onboarding.historyJson} subtitle={tr.onboarding.historyJsonDesc} chevron onPress={() => onOpen("json")} />
    </>
  );
}

export default function SetupScreen() {
  const { userId } = useSession();
  const router = useRouter();
  // Each imported year writes an `import_batch:<year>` setting; the workbook then owns categories and the opening balance.
  const settingsState = useSettingsMapState();
  const importedYears = [...settingsState.data.keys()]
    .filter((k) => k.startsWith("import_batch:"))
    .map((k) => k.slice("import_batch:".length))
    .sort((a, b) => a.localeCompare(b));
  const hasImport = importedYears.length > 0;
  // Template: every recommended category is shown and pre-selected; the user
  // unticks the ones they don't want.
  const [selectedTemplate, setSelectedTemplate] = useState<string[]>(DEFAULT_TEMPLATES);
  const [startMonth, setStartMonth] = useState(monthKeyOf(todayISO()));
  const [opening, setOpening] = useState<{ raw: string; minor: number | null }>({ raw: "", minor: 0 });
  const [seeded, setSeeded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [advancedSetup, setAdvancedSetup] = useState(false);
  const [committed, setCommitted] = useState(false);
  const operationGuard = useOperationGuard();
  const initialStartMonth = useRef(startMonth).current;
  const sourceDrafts = useSourceDrafts();
  const personDrafts = usePersonDrafts(sourceDrafts.personRemoved);
  const { persons } = personDrafts;
  const draftDirty =
    JSON.stringify(selectedTemplate) !== JSON.stringify(hasImport ? [] : DEFAULT_TEMPLATES) ||
    startMonth !== initialStartMonth ||
    opening.raw.trim() !== "" ||
    personDrafts.dirty ||
    sourceDrafts.dirty;
  const { allowExit } = useDirtyExitGuard(draftDirty && !busy && !committed);
  const { status: dataStatus, ready: dataReady, retry: retryData } = combineLiveStates([settingsState]);

  // Once an import lands, drop the pre-selected template so we don't seed empty
  // template columns beside the imported ones. Guarded so the user can still
  // re-tick extras afterwards without them being wiped again.
  const importClearedRef = useRef(false);
  useEffect(() => {
    if (hasImport && !importClearedRef.current) {
      importClearedRef.current = true;
      setSelectedTemplate([]);
    }
  }, [hasImport]);

  // `seedWorkspace` is idempotent (deterministic ids), so it runs on each importer open and again on commit.
  // Without `includeTemplates`, decide from persisted import state: the live `hasImport` can still be false right after the wizard returns.
  const ensureSeeded = async (includeTemplates?: boolean): Promise<boolean> => {
    if (!userId) return false;
    const include = includeTemplates ?? (!(await hasImportedData(userId)) || importClearedRef.current);
    await seedWorkspace(userId, {
      templateCategories: include ? ALL_TEMPLATES.filter((c) => selectedTemplate.includes(c.name)) : [],
      startMonth,
      openingBalanceMinor: opening.minor ?? 0,
      persons: persons.map((name, i) => ({ name, isSelf: i === 0 })),
      sources: sourceDrafts.sources,
    });
    setSeeded(true);
    return true;
  };

  const openImporter = (choice: HistoryChoice) => operationGuard.run(async () => {
    if (!userId) return;
    try {
      if (choice === "json") {
        // Pick the file before entering the busy state: the picker's promise may never settle when the dialog is dismissed.
        const picked = await DocumentPicker.getDocumentAsync({ type: "application/json", copyToCacheDirectory: true });
        if (picked.canceled || !picked.assets[0]) return;
        setBusy(true);
        const content = await readPickedText(picked.assets[0], MAX_BACKUP_BYTES, tr.errors.backupTooLarge, tr.errors.invalidBackupFile);
        // Validate and restore the complete workspace atomically. Seeding first
        // would leave a partial starter workspace behind when a corrupt backup
        // is rejected or the restore write fails.
        const bundle = parseExportBundleText(content);
        await restoreWithoutNegativeBalanceHint(() => importBundle(userId, bundle));
        scheduleSync(userId);
        setSeeded(true);
        return;
      }
      setBusy(true);
      // Manual history writes into the selected templates; a spreadsheet import
      // brings its own columns, so don't pre-seed defaults beside them.
      if (!(await ensureSeeded(choice === "manual"))) return;
      allowExit(() => router.push(choice === "manual" ? "/bulk-entry" : "/import-wizard"));
    } catch (e) {
      devError("onboarding.import", e);
      void appError(userMessage(e, tr.errors.saveFailed));
    } finally {
      setBusy(false);
    }
  });

  const commit = () => operationGuard.run(async () => {
    if (!userId) return;
    const open = sourceDrafts.form.name.trim() !== "" || sourceDrafts.editing != null || personDrafts.newPerson.trim() !== "" || personDrafts.editing != null;
    if (advancedSetup && open) return void appError(tr.onboarding.finishAdding);
    setBusy(true);
    try {
      await ensureSeeded();
      await finalizeOnboarding(userId);
      scheduleSync(userId);
      setCommitted(true);
      // The root route guard navigates once the live `onboarded` flag flips; navigating here bounced while it was still false. `busy` stays set until this screen unmounts.
    } catch (e) {
      devError("onboarding.commit", e);
      void appError(userMessage(e, tr.errors.saveFailed));
      setBusy(false);
    }
  });

  if (!dataReady) return <DataGateScreen status={dataStatus} retry={retryData} width="focus"><Welcome /></DataGateScreen>;

  const openingField = (label: string) => (
    <MoneyField label={label} value={hasImport ? "" : opening.raw} disabled={hasImport} onChangeMinor={(raw, minor) => setOpening({ raw, minor })} />
  );
  return (
    <Screen width="focus">
      <Welcome />
      <DataStateNotice status={dataStatus} retry={retryData} />
      <OnboardingJourney />
      {hasImport ? <Notice tone="success" text={tr.onboarding.importedBanner(importedYears.join(", "))} /> : null}
      {!advancedSetup ? (
        <>
          <Card>
            <PanelHeader icon={Zap} title={tr.onboarding.quickTitle} description={tr.onboarding.quickHint} />
            {openingField(tr.onboarding.quickBalance)}
            <Body muted style={{ ...type.small, marginBottom: spacing.md }}>
              {hasImport ? tr.onboarding.importedOpeningNote : tr.onboarding.quickDefaults(selectedTemplate.length)}
            </Body>
            <Button label={tr.onboarding.quickStart} onPress={() => void commit()} loading={busy} />
            <Button label={tr.onboarding.customizeSetup} variant="ghost" onPress={() => setAdvancedSetup(true)} />
          </Card>
          {!hasImport ? (
            <>
              <SectionHeader description={tr.onboarding.existingDataHint}>{tr.onboarding.existingDataTitle}</SectionHeader>
              <Card rows>
                <HistoryImportRows onOpen={(choice) => void openImporter(choice)} manual={false} />
              </Card>
            </>
          ) : null}
        </>
      ) : (
        <>
          <TemplateStep selected={selectedTemplate} onSelected={setSelectedTemplate} hasImport={hasImport} />
          <Card>
            <PanelHeader icon={Scale} title={`2 · ${tr.onboarding.startTitle}`} description={hasImport ? tr.onboarding.importedOpeningNote : tr.onboarding.openingHint} />
            <FieldLabel>{tr.onboarding.startMonth}</FieldLabel>
            <MonthStepper value={startMonth} onChange={setStartMonth} max={monthKeyOf(todayISO())} />
            {openingField(tr.onboarding.openingBalance)}
          </Card>
          <PersonsStep drafts={personDrafts} />
          <SourcesStep drafts={sourceDrafts} persons={persons} />
          {/* `rows`: the last history row is the card's last child, and a pressable row at an edge lights all the way
              to it. The heading carries the top padding the card gives up. */}
          <Card rows>
            <View style={{ paddingTop: density.list.cardPadding }}>
              <PanelHeader icon={CalendarPlus} title={`5 · ${tr.onboarding.historyPrompt}`} description={tr.onboarding.historyHint} />
            </View>
            <HistoryImportRows onOpen={(choice) => void openImporter(choice)} manual />
            {seeded ? (
              <Body muted style={{ ...type.small, marginTop: spacing.sm, marginBottom: density.list.cardPadding }}>{tr.onboarding.historySeeded}</Body>
            ) : null}
          </Card>
          <Button label={tr.onboarding.finishStart} onPress={() => void commit()} loading={busy} />
          <Button label={tr.onboarding.quickMode} variant="ghost" onPress={() => setAdvancedSetup(false)} />
        </>
      )}
    </Screen>
  );
}
