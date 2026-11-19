<script setup lang="ts">
import { I18nT, useI18n } from "vue-i18n";
import NautilusLogoGlow from "@/components/NautilusLogoGlow.vue";
import { Link } from "@/components/ui/link";
import { INFO_LINKS, UPSTREAM_URL, WALLET_NAME } from "@/constants/yolo";
import pkg from "../../package.json";

const { t } = useI18n();

const staging = import.meta.env.MODE === "staging";
const version = `v${pkg.version}-`;
const shortGitHash = import.meta.env.GIT_COMMIT_HASH.slice(0, 7);
</script>

<template>
  <div class="flex grow flex-col gap-5 p-4">
    <NautilusLogoGlow class="mx-auto shrink-0" />
    <div class="text-center">
      <h1 v-once class="m-auto text-2xl">
        <!-- eslint-disable-next-line @intlify/vue-i18n/no-raw-text -->
        <span>{{ staging ? `${WALLET_NAME} (Canary)` : WALLET_NAME }}</span>
      </h1>

      <div v-once class="text-muted-foreground text-center">{{ version }}{{ shortGitHash }}</div>
    </div>

    <I18nT
      keypath="about.forkOf"
      tag="div"
      class="text-muted-foreground text-center text-sm"
      scope="global"
    >
      <template #upstream>
        <Link external :href="UPSTREAM_URL">{{ t("about.nautilusWallet") }}</Link>
      </template>
    </I18nT>

    <div class="grow"></div>

    <div class="flex flex-row items-center justify-center gap-8">
      <Link external :display-external-icon="false" :href="INFO_LINKS.sourceCode"
        ><svg
          fill="currentColor"
          role="img"
          class="h-5"
          viewBox="0 0 24 24"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
          /></svg
      ></Link>
    </div>

    <div
      v-if="INFO_LINKS.privacyPolicy || INFO_LINKS.termsOfUse"
      class="text-muted-foreground flex flex-row items-center justify-evenly text-center text-sm"
    >
      <Link v-if="INFO_LINKS.privacyPolicy" external :href="INFO_LINKS.privacyPolicy">{{
        t("common.privacyPolicy")
      }}</Link>
      <!-- <Separator orientation="vertical" /> -->
      <Link v-if="INFO_LINKS.termsOfUse" external :href="INFO_LINKS.termsOfUse">{{
        t("common.termsOfUse")
      }}</Link>
    </div>
  </div>
</template>
