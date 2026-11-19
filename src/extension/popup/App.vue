<script setup lang="ts">
import { ChevronLeftIcon, TriangleAlertIcon } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import { useAppStore } from "@/stores/appStore";
import NautilusLogo from "@/components/NautilusLogo.vue";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import Toaster from "@/components/ui/toast/Toaster.vue";
import { WalletSwitcher } from "@/components/wallet";
import { isPopup } from "@/common/browser";
import NavHeader from "./components/NavHeader.vue";

const app = useAppStore();
const { t } = useI18n();
</script>

<template>
  <div
    class="bg-background flex h-screen min-h-150 min-w-90 flex-col overflow-hidden md:mx-auto md:w-4/12 md:shadow-lg"
    :class="{ 'max-w-90': isPopup() }"
  >
    <template v-if="$route.meta.fullPage">
      <div v-if="app.viewTitle" class="flex w-full flex-row items-center p-4 pb-0">
        <Button class="z-10" variant="ghost" size="icon" @click="$router.back">
          <ChevronLeftIcon />
        </Button>

        <div class="-ml-9 flex w-full flex-col text-center">
          <div class="text-lg leading-tight font-semibold tracking-tight">
            {{ app.viewTitle }}
          </div>
        </div>
      </div>
    </template>
    <div v-else class="flex-initial">
      <div class="bg-header flex flex-row items-center justify-between gap-6 px-4 py-3 pb-1">
        <WalletSwitcher />
        <NautilusLogo class="mx-4" />
      </div>
      <NavHeader />
    </div>

    <!-- the settings stay reachable so that the server can be changed -->
    <div
      v-if="app.wrongNetworkServer && $route.name !== 'wallet-settings'"
      class="flex grow flex-col justify-center gap-4 p-4"
    >
      <Alert variant="destructive">
        <TriangleAlertIcon />
        <AlertTitle>{{ t("settings.global.wrongServerNetwork") }}</AlertTitle>
        <AlertDescription class="break-all">{{ app.wrongNetworkServer }}</AlertDescription>
      </Alert>
      <Button @click="$router.push({ name: 'wallet-settings' })">
        {{ t("header.menu.settings") }}
      </Button>
    </div>
    <router-view v-else />
  </div>

  <Toaster />
</template>
