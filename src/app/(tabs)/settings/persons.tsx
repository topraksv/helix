/** Person management (§2.11): named people; non-self people are watch-only. */

import { useRef, useState } from "react";
import { View, type ViewInstance } from "react-native";
import { usePersonsState, useUserId } from "../../../data/hooks";
import { combineLiveStates } from "../../../data/live-state";
import {
  deleteUnreferencedPerson,
  createPerson,
  personReferenceUsage,
  reassignAndDeletePerson,
  ReferencedRecordError,
  renamePerson,
  restorePerson,
  type PersonReferenceUsage,
} from "../../../data/repo";
import { scheduleSync } from "../../../sync/engine";
import { tr } from "../../../i18n/tr";
import Eye from "lucide-react-native/icons/eye";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import Trash from "lucide-react-native/icons/trash";
import UserRound from "lucide-react-native/icons/user-round";
import { Body, Button, Card, CardList, CardListSkeleton, DataGateScreen, DataStateNotice, IconButton, InlineEditRow, ListRow, PanelHeader, QuickAddRow, Row, Screen, SectionHeader, TextField } from "../../../ui/components";
import { ReferenceInUseCard } from "../../../ui/category-delete-sheet";
import { INPUT_LIMITS } from "../../../domain/input";
import { spacing, useTheme } from "../../../ui/theme";
import { useOperationGuard } from "../../../ui/operation-guard";
import { confirmDiscard, useDirtyExitGuard } from "../../../kit/ui/dirty-exit";
import { WorkspaceSplit } from "../../../ui/workspace-layout";
import { appError } from "../../../kit/ui/dialog";
import { bornHere } from "../../../kit/ui/row-birth";
import { showUndo } from "../../../kit/ui/undo";
import { warningNotice } from "../../../kit/ui/haptics";

export default function PersonsScreen() {
  const userId = useUserId();
  const personsState = usePersonsState();
  const persons = personsState.data;
  const { palette } = useTheme();
  const operationGuard = useOperationGuard();
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const plus = useRef<ViewInstance>(null);
  const [attempted, setAttempted] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [resolving, setResolving] = useState<{ person: (typeof persons)[number]; usage: PersonReferenceUsage } | null>(null);
  const [replacementId, setReplacementId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const editingPerson = editingId ? persons.find((person) => person.id === editingId) : null;
  const editDraftDirty = Boolean(editingPerson && editName.trim() !== editingPerson.name);
  useDirtyExitGuard(name.trim() !== "" || editDraftDirty);
  const { status: dataStatus, ready: dataReady, retry: retryData } = combineLiveStates([personsState]);

  const rename = async (p: (typeof persons)[number], newName: string) => {
    try {
      await renamePerson(userId, p, newName);
      scheduleSync(userId);
      setEditingId(null);
    } catch {
      void appError(tr.errors.saveFailed);
    }
  };

  const add = async () => {
    if (!name.trim()) return setAttempted(true);
    await operationGuard.run(async () => {
      setAdding(true);
      try {
        bornHere(plus);
        await createPerson(userId, name);
        scheduleSync(userId);
        setName("");
        setAttempted(false);
      } catch {
        void appError(tr.errors.saveFailed);
      } finally {
        setAdding(false);
      }
    });
  };

  const remove = async (p: (typeof persons)[number]) => {
    if (deleting) return;
    setDeleting(true);
    try {
      const usage = await personReferenceUsage(userId, p.id);
      if (usage.total > 0) {
        setResolving({ person: p, usage });
        setReplacementId(persons.find((person) => person.id !== p.id && person.isSelf)?.id ?? persons.find((person) => person.id !== p.id)?.id ?? null);
        return;
      }
      const snapshot = await deleteUnreferencedPerson(userId, p.id);
      scheduleSync(userId);
      if (snapshot) {
        warningNotice();
        showUndo(`${p.name} · ${tr.common.deleted}`, () => {
          return restorePerson(userId, snapshot).then(() => scheduleSync(userId));
        }, "warning");
      }
    } catch (error) {
      if (error instanceof ReferencedRecordError) {
        const usage = await personReferenceUsage(userId, p.id);
        setResolving({ person: p, usage });
      } else {
        void appError(tr.errors.saveFailed);
      }
    } finally {
      setDeleting(false);
    }
  };

  const target = persons.find((person) => person.id === replacementId);
  const reassign = async () => {
    if (!resolving || !target || deleting) return;
    setDeleting(true);
    try {
      await reassignAndDeletePerson(userId, resolving.person.id, target.id);
      scheduleSync(userId);
      setResolving(null);
      setReplacementId(null);
    } catch {
      void appError(tr.errors.saveFailed);
    } finally {
      setDeleting(false);
    }
  };

  const usageRows = resolving
    ? ([
        [tr.references.paymentSources, resolving.usage.paymentSources],
        [tr.references.installmentPlans, resolving.usage.installmentPlans],
        [tr.references.transactions, resolving.usage.transactions],
        [tr.references.subscriptions, resolving.usage.subscriptions],
        [tr.references.recurringIncomes, resolving.usage.recurringIncomes],
      ] as [string, number][]).filter(([, count]) => count > 0)
    : [];

  const title = tr.settings.persons;
  if (!dataReady) return <DataGateScreen width="workspace" title={title} back="/(tabs)/settings" status={dataStatus} retry={retryData} skeleton={<CardListSkeleton />} />;

  return (
    <Screen title={title} back="/(tabs)/settings" width="workspace">
      <DataStateNotice status={dataStatus} retry={retryData} />
      <WorkspaceSplit
        testID="persons-workspace"
        wideLayout={persons.length === 0 ? "stack" : "split"}
        primary={(
          <View>
            <Card>
              <PanelHeader icon={Plus} title={tr.persons.addTitle} description={tr.persons.addHint} />
              <QuickAddRow
                label={tr.onboarding.addPerson}
                value={name}
                onChangeText={setName}
                onSubmitEditing={() => void add()}
                examples={tr.placeholders.person}
                maxLength={INPUT_LIMITS.text}
                error={attempted && !name.trim() ? tr.required.name : null}
              >
                <View ref={plus} collapsable={false}>
                  <Button label={tr.common.add} onPress={() => void add()} loading={adding} />
                </View>
              </QuickAddRow>
            </Card>
            {resolving ? (
              <ReferenceInUseCard
                title={tr.references.personInUse(resolving.person.name)}
                rows={usageRows}
                chooseLabel={tr.references.choosePerson}
                options={persons.filter((person) => person.id !== resolving.person.id)}
                value={replacementId}
                onChange={setReplacementId}
                outcome={target ? tr.references.reassignPersonConfirm(resolving.usage.total, target.name) : null}
                onConfirm={() => void reassign()}
                onCancel={() => setResolving(null)}
                busy={deleting}
              />
            ) : null}
          </View>
        )}
        secondary={(
          <View>
            <SectionHeader description={tr.persons.listHint}>{tr.persons.listTitle}</SectionHeader>
            <CardList
              items={[...persons].sort((a, b) => Number(b.isSelf) - Number(a.isSelf))}
              keyExtractor={(p) => p.id}
              bornFrom={plus}
              renderItem={(p) => editingId === p.id ? (
                <InlineEditRow
                  field={<TextField accessibilityLabel={`${tr.common.edit} · ${p.name}`} value={editName} onChangeText={setEditName} maxLength={INPUT_LIMITS.text} />}
                  onCancel={() => setEditingId(null)}
                  dirty={editDraftDirty}
                  onSave={() => void rename(p, editName)}
                  saveDisabled={!editName.trim()}
                />
              ) : (
                <ListRow
                  icon={p.isSelf ? UserRound : Eye}
                  iconColor={p.isSelf ? palette.accentText : palette.textSecondary}
                  title={p.name}
                  subtitle={p.isSelf ? tr.persons.ownerHint : tr.persons.watchedHint}
                  right={(
                    <Row gap={0}>
                      <IconButton
                        icon={Pencil}
                        label={`${tr.common.edit} · ${p.name}`}
                        onPress={() => confirmDiscard(editDraftDirty, () => {
                          setEditingId(p.id);
                          setEditName(p.name);
                        })}
                      />
                      {p.isSelf ? null : <IconButton icon={Trash} tone="danger" label={`${tr.common.delete} · ${p.name}`} onPress={() => void remove(p)} />}
                    </Row>
                  )}
                />
              )}
            />
            {persons.every((p) => p.isSelf) ? <Body muted style={{ marginBottom: spacing.md }}>{tr.persons.soloOverview}</Body> : null}
          </View>
        )}
      />
    </Screen>
  );
}
