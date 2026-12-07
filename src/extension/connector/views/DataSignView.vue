<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { ErgoMessage, MessageType } from "@fleet-sdk/core";
import { hex } from "@fleet-sdk/crypto";
import { useRegle } from "@regle/core";
import { useEventListener } from "@vueuse/core";
import { AlertCircleIcon } from "@lucide/vue";
import type { JsonObject } from "type-fest";
import { useI18n } from "vue-i18n";
import { useAppStore } from "@/stores/appStore";
import { useWalletStore } from "@/stores/walletStore";
import ActionFooter from "@/components/ActionFooter.vue";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormField } from "@/components/ui/form";
import { PasswordInput } from "@/components/ui/input";
import { JsonViewer } from "@/components/ui/json-viewer";
import { ScrollArea } from "@/components/ui/scroll-area";
import { signMessage } from "@/chains/ergo/signing";
import { extractErrorMessage } from "@/common/utils";
import { useActivationDelay } from "@/composables/useActivationDelay";
import { NETWORK } from "@/constants/ergo";
import { usePasswordPrompt } from "@/composables/usePasswordPrompt";
import { connectedDAppsDbService } from "@/database/connectedDAppsDbService";
import RequestHeader from "@/extension/connector/components/RequestHeader.vue";
import { AsyncRequest } from "@/extension/connector/rpc/asyncRequestQueue";
import { error, InternalRequest, success } from "@/extension/connector/rpc/protocol";
import { queue } from "@/extension/connector/rpc/uiRpcHandlers";
import { APIErrorCode, SignErrorCode } from "@/types/connector";
import type { SignDataArgs } from "@/types/d.ts/webext-rpc";

const app = useAppStore();
const wallet = useWalletStore();
const { t } = useI18n();

const request = ref<AsyncRequest<SignDataArgs>>();
const password = ref("");
const signing = ref(false);
const walletId = ref(0);
/** True once the connected wallet, and not any other, is the one loaded. */
const walletReady = computed(
  () => !!walletId.value && wallet.id === walletId.value && !wallet.loading
);
const prompt = usePasswordPrompt(
  () => walletId.value,
  () => (walletReady.value ? wallet.name : "")
);
const activated = useActivationDelay(request);
const messageData = ref<string | JsonObject>();
const messageType = ref<string>();
const encodedMessage = ref<string>();
let ergoMessage: ErgoMessage;

const isReadonly = computed(() => walletReady.value && wallet.type === "readonly");
const isLedger = computed(() => walletReady.value && wallet.type === "ledger");

const detachUnloadListener = useEventListener(window, "beforeunload", refuse);

const { r$ } = useRegle(
  { password },
  { password: { required: prompt.requiredRule(() => isLedger.value) } },
  { autoDirty: false, lazy: true }
);

onMounted(async () => {
  const req = queue.pop(InternalRequest.SignData);
  if (!req) return;

  const connection = await connectedDAppsDbService.getByOrigin(req.origin);
  if (!connection || !connection.walletId) {
    req.resolve(error(APIErrorCode.Refused, "Unauthorized."));
    window.close();
    return;
  }

  request.value = req;
  walletId.value = connection.walletId;

  // the network byte keeps the signature from being valid for Ergo verifiers
  ergoMessage = ErgoMessage.fromData(req.data.message, NETWORK);
  messageData.value = decodeMessageData(ergoMessage);
  messageType.value = decodeMessageType(ergoMessage);
  encodedMessage.value = ergoMessage.encode();
});

function decodeMessageData(message: ErgoMessage) {
  const data = message.getData();

  if (!data) return "";
  if (message.type === MessageType.String) return data as string;
  if (message.type === MessageType.Json) return data as JsonObject;
  return hex.encode(data as Uint8Array);
}

function decodeMessageType(message: ErgoMessage) {
  switch (message.type) {
    case MessageType.String:
      return t("connector.signData.dataType.text");
    case MessageType.Json:
      return t("connector.signData.dataType.json");
    case MessageType.Hash:
      return t("connector.signData.dataType.hash");
    case MessageType.Binary:
    default:
      return t("connector.signData.dataType.binary");
  }
}

watch(
  () => app.loading,
  (loading) => setWallet(loading, walletId.value),
  { immediate: true }
);

watch(
  () => walletId.value,
  (walletId) => setWallet(app.loading, walletId),
  { immediate: true }
);

function setWallet(loading: boolean, walletId: number) {
  if (loading || !walletId) return;
  // a wallet that fails to load ends the request; a superseded load returns without rejecting
  wallet.load(walletId).catch((e) => {
    request.value?.resolve(error(APIErrorCode.InternalError, extractErrorMessage(e)));
    detachUnloadListener();
    window.close();
  });
}

async function sign() {
  // the form calls this on Enter as well as the button, so the button's conditions apply here
  if (
    !activated.value ||
    signing.value ||
    !walletReady.value ||
    isReadonly.value ||
    isLedger.value ||
    !request.value
  ) {
    return;
  }

  // taken before the first wait, so a second call can't start another run
  signing.value = true;

  try {
    if (!(await r$.$validate()).valid) return;

    try {
      const proof = await signMessage(
        ergoMessage,
        [request.value.data.address],
        walletId.value,
        prompt.passwordOrSession(password.value)
      );

      if (!request.value) return proverError(t("wallet.emptyProof"));
      request.value.resolve(success(proof));

      detachUnloadListener();
      window.close();
    } catch (e) {
      if (!(await prompt.handleError(e))) {
        request.value.resolve(proverError(typeof e === "string" ? e : (e as Error).message));
      }
    }
  } finally {
    signing.value = false;
  }
}

function proverError(message: string) {
  return error(SignErrorCode.ProofGeneration, message);
}

function cancel() {
  refuse();
  detachUnloadListener();
  window.close();
}

function refuse() {
  if (!request.value) return;
  request.value.resolve(error(APIErrorCode.Refused, "User rejected."));
}
</script>

<template>
  <div class="flex min-h-0 grow flex-col">
    <RequestHeader
      i18n-keypath="connector.signData.header"
      :favicon="request?.favicon"
      :origin="request?.origin"
    />

    <ScrollArea type="hover" class="min-h-0 grow" hide-outline>
      <div class="p-4">
        <Card>
          <CardHeader>
            <CardTitle>{{ messageType }}</CardTitle>
            <CardDescription class="text-xs break-all">{{ encodedMessage }}</CardDescription>
          </CardHeader>

          <CardContent class="flex flex-col">
            <div v-if="typeof messageData === 'string'" class="font-mono text-xs break-all">
              {{ messageData }}
            </div>

            <JsonViewer v-else :data="messageData" class="-mx-2" />
          </CardContent>
        </Card>
      </div>
    </ScrollArea>

    <ActionFooter>
      <Alert v-if="isReadonly || isLedger" variant="destructive">
        <AlertCircleIcon class="size-5" />
        <AlertTitle v-if="isReadonly">{{ t("wallet.readonlyWallet") }}</AlertTitle>
        <AlertTitle v-else-if="isLedger">{{ t("wallet.ledgerWallet") }}</AlertTitle>
        <AlertDescription>{{ t("wallet.cantSignData") }}</AlertDescription>
      </Alert>

      <Form v-else-if="!prompt.unlocked" @submit="sign">
        <FormField :validation="r$.password">
          <PasswordInput
            v-model="password"
            :placeholder="prompt.label"
            type="password"
            @blur="r$.password.$touch()"
          />
        </FormField>
      </Form>

      <div class="flex flex-row gap-3">
        <Button class="flex-1" variant="outline" size="lg" @click="cancel">{{
          t("common.cancel")
        }}</Button>
        <Button
          class="flex-2"
          size="lg"
          :disabled="!walletReady || isReadonly || isLedger || !activated"
          @click="sign"
          >{{ t("common.sign") }}</Button
        >
      </div>
    </ActionFooter>
  </div>
</template>
