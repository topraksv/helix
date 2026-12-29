/**
 * Report a problem from inside the app (spec §13.1).
 *
 * The category is a `ChoiceTile` grid and not a `Select`, because the six
 * options ARE the content of the decision: each carries a sentence saying what
 * belongs in it, and a dropdown would hide exactly the part that makes the
 * reporter and the owner mean the same thing by "görsel hata".
 *
 * Every refusal is INLINE and immediate. An alert for a file that is too big
 * interrupts the person to tell them something the form could have shown them
 * where they were already looking, and it says nothing about how far over the
 * limit they were — so each message names the real figure and stays on screen
 * beside the control that produced it.
 */

import { useState } from "react";
import { View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Image } from "expo-image";
import * as DocumentPicker from "expo-document-picker";
import ImagePlus from "lucide-react-native/icons/image-plus";
import Send from "lucide-react-native/icons/send";
import X from "lucide-react-native/icons/x";
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_IMAGE_MIME_TYPES,
  FEEDBACK_MESSAGE_MAX,
  FEEDBACK_MESSAGE_MIN,
  MAX_FEEDBACK_IMAGES,
  MAX_FEEDBACK_IMAGE_BYTES,
  MAX_FEEDBACK_TOTAL_IMAGE_BYTES,
  byteSizeLabel,
  feedbackAttachmentRejection,
  feedbackImagesBytes,
  feedbackMessageRejection,
  type FeedbackCategory,
  type FeedbackImageRejection,
} from "../kit/domain/feedback";
import { sendFeedback, type FeedbackImage } from "../kit/services/feedback";
import { useSession } from "../kit/auth/session";
import { isEmail } from "../kit/domain/names";
import { readPickedBytes } from "../kit/services/picked-file";
import { devError } from "../services/logger";
import { tr } from "../i18n/tr";
import {
  Body,
  Button,
  ChoiceTile,
  EMAIL_FIELD,
  FieldError,
  IconButton,
  Notice,
  rowsOf,
  Screen,
  SectionHeader,
  TextField,
  useTileColumns,
} from "../ui/components";
import { useDirtyExitGuard } from "../kit/ui/dirty-exit";
import { radioGroupKeys } from "../kit/ui/keys";
import { navigateBack } from "../kit/ui/navigation";
import { controlSize, density, pillButton, radius, screenshot, spacing, type, useTheme } from "../ui/theme";
import { showNotice } from "../kit/ui/undo";
import { successNotice } from "../kit/ui/haptics";

/** A note under a heading starts on the heading's own edge. */
const PROSE = { ...type.small, paddingHorizontal: density.list.cardPadding } as const;

/** A picked screenshot, plus what the form needs to show it. */
interface PickedImage extends FeedbackImage {
  displayName: string;
  /** The picker's own URI, used only to draw the thumbnail. */
  uri: string;
}

const PER_IMAGE_LABEL = byteSizeLabel(MAX_FEEDBACK_IMAGE_BYTES);
const TOTAL_LABEL = byteSizeLabel(MAX_FEEDBACK_TOTAL_IMAGE_BYTES);

const REFUSED: Record<Exclude<Awaited<ReturnType<typeof sendFeedback>>, "sent">, string> = {
  unconfigured: tr.feedback.unconfigured,
  unauthenticated: tr.feedback.unauthenticated,
  rateLimited: tr.feedback.rateLimited,
  failed: tr.feedback.failed,
};

export default function FeedbackScreen() {
  const router = useRouter();
  // Signed out, from sign-in after a failure: an address to answer, and no screenshots.
  const signedIn = useSession((s) => s.userId != null);
  const [replyTo, setReplyTo] = useState(useLocalSearchParams<{ email?: string }>().email ?? "");
  const home = signedIn ? "/settings" : "/sign-in";
  const { palette } = useTheme();
  const columns = useTileColumns(2);
  const [category, setCategory] = useState<FeedbackCategory>("visual");
  const [message, setMessage] = useState("");
  const [images, setImages] = useState<PickedImage[]>([]);
  const [imageError, setImageError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Shown only after a send is attempted, so the form does not scold as you type. */
  const [attempted, setAttempted] = useState(false);

  const trimmed = message.trim();
  const rejection = feedbackMessageRejection(message);
  const messageError = attempted && rejection
    ? rejection === "empty"
      ? tr.feedback.rejected.empty
      : rejection === "tooShort"
        ? tr.feedback.rejected.tooShort(FEEDBACK_MESSAGE_MIN, trimmed.length)
        : tr.feedback.rejected.tooLong(FEEDBACK_MESSAGE_MAX, trimmed.length)
    : null;
  const usedBytes = feedbackImagesBytes(images.map((image) => ({ byteLength: image.bytes.byteLength })));
  const full = images.length >= MAX_FEEDBACK_IMAGES;

  /** Why this file cannot join the ones already picked, said with real figures. */
  const refusalText = (reason: FeedbackImageRejection, mimeType: string, byteLength: number): string => {
    if (reason === "type") return tr.feedback.rejected.type(mimeType || tr.feedback.rejected.unknownType);
    if (reason === "size") return tr.feedback.rejected.size(PER_IMAGE_LABEL, byteSizeLabel(byteLength));
    if (reason === "count") return tr.feedback.rejected.count(MAX_FEEDBACK_IMAGES);
    return tr.feedback.rejected.total(TOTAL_LABEL, byteSizeLabel(usedBytes), byteSizeLabel(byteLength));
  };

  const pickImages = async () => {
    setImageError(null);
    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: [...FEEDBACK_IMAGE_MIME_TYPES],
        copyToCacheDirectory: true,
        multiple: true,
      });
      if (picked.canceled || !picked.assets?.length) return;

      // Accumulated inside the loop, not read from state: each accepted file
      // changes what the next one is allowed to be, and `setImages` has not
      // landed yet when the second file is checked.
      const accepted: PickedImage[] = [];
      let firstRefusal: string | null = null;
      for (const asset of picked.assets) {
        const mimeType = asset.mimeType ?? "";
        const sofar = [...images, ...accepted].map((image) => ({ byteLength: image.bytes.byteLength }));
        // The type is knowable without reading the file, so a PDF is refused
        // before its bytes are ever loaded.
        const typeRejection = feedbackAttachmentRejection(sofar, { mimeType, byteLength: 1 });
        if (typeRejection === "type" || typeRejection === "count") {
          firstRefusal ??= refusalText(typeRejection, mimeType, asset.size ?? 0);
          continue;
        }
        let bytes: Uint8Array;
        try {
          bytes = await readPickedBytes(asset, MAX_FEEDBACK_IMAGE_BYTES, tr.feedback.rejected.size(PER_IMAGE_LABEL, byteSizeLabel(asset.size ?? MAX_FEEDBACK_IMAGE_BYTES + 1)));
        } catch (error) {
          devError("feedback.read", error);
          firstRefusal ??= asset.size != null && asset.size > MAX_FEEDBACK_IMAGE_BYTES
            ? tr.feedback.rejected.size(PER_IMAGE_LABEL, byteSizeLabel(asset.size))
            : tr.feedback.rejected.unreadable;
          continue;
        }
        const reason = feedbackAttachmentRejection(sofar, { mimeType, byteLength: bytes.byteLength });
        if (reason) {
          firstRefusal ??= refusalText(reason, mimeType, bytes.byteLength);
          continue;
        }
        const name = asset.name || `ekran-goruntusu-${images.length + accepted.length + 1}`;
        if ([...images, ...accepted].some((image) => image.displayName === name && image.bytes.byteLength === bytes.byteLength)) {
          firstRefusal ??= tr.feedback.rejected.duplicate;
          continue;
        }
        accepted.push({ mimeType, filename: name, displayName: name, uri: asset.uri, bytes });
      }
      if (accepted.length > 0) setImages((current) => [...current, ...accepted]);
      // One message, for the first thing that went wrong: a list of four
      // refusals is not more useful than the reason the first one failed.
      setImageError(firstRefusal);
    } catch (error) {
      devError("feedback.pick", error);
      setImageError(tr.feedback.rejected.unreadable);
    }
  };

  const removeImage = (index: number) => {
    setImageError(null);
    setImages((current) => current.filter((_, position) => position !== index));
  };

  /**
   * An unsent report is a draft, and a screenshot is the expensive half of it.
   *
   * Nothing here is persisted: leaving the screen drops the message and every
   * picked file, and a picture is the one part a person cannot retype. The
   * guard asks before that happens, on the same terms as every other form in
   * the app — the pictures are counted as well as the words, because attaching
   * three screenshots and typing nothing is still work worth protecting.
   */
  const { allowExit } = useDirtyExitGuard((message.trim().length > 0 || images.length > 0) && !busy);

  const submit = async () => {
    setAttempted(true);
    if (rejection !== null || (!signedIn && !isEmail(replyTo))) return;
    setBusy(true);
    try {
      const result = await sendFeedback(signedIn ? { category, message, images } : { category, message, images: [], replyTo });
      if (result === "sent") {
        successNotice();
        showNotice(tr.feedback.sent);
        // The report has left the device, so there is no draft left to lose:
        // the guard has to be told, or it would ask about discarding the thing
        // it just watched being sent.
        allowExit(() => navigateBack(router, home));
        return;
      }
      setImageError(REFUSED[result]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title={tr.feedback.title} back={home} width="form">
      <Body muted style={{ marginBottom: spacing.lg }}>{tr.feedback.intro}</Body>

      <SectionHeader>{tr.feedback.categoryLabel}</SectionHeader>
      <View role="radiogroup" {...radioGroupKeys()} accessibilityLabel={tr.feedback.categoryLabel} style={{ gap: spacing.sm }}>
        {rowsOf(FEEDBACK_CATEGORIES, columns).map((row, at) => (
          <View key={at} style={{ flexDirection: "row", gap: spacing.sm }}>
            {row.map((value) => (
              <ChoiceTile
                key={value}
                label={tr.feedback.category[value]}
                description={tr.feedback.categoryHint[value]}
                selected={category === value}
                minHeight={controlSize.minimumTarget}
                onPress={() => setCategory(value)}
              />
            ))}
          </View>
        ))}
      </View>

      <SectionHeader>{tr.feedback.messageLabel}</SectionHeader>
      <TextField
        value={message}
        // By UTF-16 length, as the count and the check read it: the field caps by whole characters.
        onChangeText={(value) => setMessage(value.slice(0, FEEDBACK_MESSAGE_MAX))}
        multiline
        maxLength={FEEDBACK_MESSAGE_MAX}
        accessibilityLabel={tr.feedback.messageLabel}
        examples={tr.placeholders.feedback}
        testID="feedback-message"
      />
      {messageError ? <FieldError text={messageError} /> : null}
      {/* A live fact, not a warning: it turns amber only as the ceiling comes into reach. */}
      <Body muted style={{ ...type.small, marginTop: spacing.xs, textAlign: "right", color: message.length > FEEDBACK_MESSAGE_MAX - 200 ? palette.warningText : palette.textSecondary }}>
        {tr.feedback.messageCount(message.length, FEEDBACK_MESSAGE_MAX)}
      </Body>

      {signedIn ? (
        <>
          <SectionHeader>{tr.feedback.imageTitle}</SectionHeader>
          <Body muted style={{ ...PROSE, marginBottom: spacing.md }}>{tr.feedback.imageHint(MAX_FEEDBACK_IMAGES, PER_IMAGE_LABEL, TOTAL_LABEL)}</Body>
          {images.length > 0 ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginBottom: spacing.md }}>
              {images.map((image, index) => (
                <View key={`${image.displayName}-${index}`} style={{ alignItems: "center" }}>
                  {/* The picture itself, not a filename: nobody should have to read "IMG_4821.PNG" to check it is the right one. */}
                  <Image
                    alt=""
                    source={{ uri: image.uri }}
                    style={{ width: screenshot.thumb, height: screenshot.thumb, borderRadius: radius.sm, backgroundColor: palette.surfaceAlt }}
                    contentFit="cover"
                  />
                  <Body muted style={type.small}>{byteSizeLabel(image.bytes.byteLength)}</Body>
                  <IconButton icon={X} tone="danger" label={`${tr.feedback.imageRemove} · ${image.displayName}`} onPress={() => removeImage(index)} />
                </View>
              ))}
            </View>
          ) : null}
          <View style={{ alignItems: "flex-start" }}>
            <Button
              icon={ImagePlus}
              variant="secondary"
              label={images.length > 0 ? tr.feedback.imageAddMore : tr.feedback.imageAdd}
              onPress={() => void pickImages()}
              disabled={busy || full}
              testID="feedback-add-image"
            />
          </View>
          {images.length > 0 ? (
            <Body muted style={{ ...type.small, marginTop: spacing.xs }}>
              {full ? tr.feedback.imageFull : tr.feedback.imageCount(images.length, MAX_FEEDBACK_IMAGES, byteSizeLabel(usedBytes))}
            </Body>
          ) : null}
        </>
      ) : (
        <>
          <SectionHeader>{tr.feedback.replyToLabel}</SectionHeader>
          <TextField
            value={replyTo}
            onChangeText={setReplyTo}
            {...EMAIL_FIELD}
            suggest="email"
            accessibilityLabel={tr.feedback.replyToLabel}
            error={attempted && !isEmail(replyTo) ? tr.auth.emailInvalid : null}
          />
        </>
      )}

      {/* This form is a collection point: what is typed leaves the device through a third country. So the notice is
          said, and opened, where it is sent. */}
      <Body muted style={{ ...PROSE, marginTop: spacing.lg }}>{signedIn ? tr.feedback.privacy : tr.feedback.privacySignedOut}</Body>
      <View style={{ alignItems: "flex-start", marginLeft: density.list.cardPadding - pillButton.padX, marginBottom: spacing.lg }}>
        <Button label={tr.legal.readNotice} variant="ghost" size="sm" onPress={() => router.push("/privacy")} />
      </View>
      {/* Beside the button that was pressed, and heard as it appears. */}
      {imageError ? (
        <View testID="feedback-image-error">
          <Notice tone="error" text={imageError} />
        </View>
      ) : null}
      <Button testID="feedback-send" icon={Send} label={busy ? tr.feedback.sending : tr.feedback.send} onPress={() => void submit()} disabled={busy} loading={busy} />
    </Screen>
  );
}
