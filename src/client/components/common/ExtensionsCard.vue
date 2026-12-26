<template>
  <v-card rounded="lg">
    <v-card-title class="d-flex align-center">
      <v-avatar color="secondary" size="32" variant="tonal" class="mr-3">
        <v-icon size="18">mdi-puzzle</v-icon>
      </v-avatar>
      {{ t('settings.extensions.title') }}
    </v-card-title>

    <v-card-text>
      <p class="text-body-2 text-medium-emphasis mb-2">
        {{ t('settings.extensions.description') }}
      </p>

      <v-list
        v-if="extensions.length > 0"
        density="compact"
        border
        rounded="lg"
        elevation="0"
        class="extension-list py-0 mb-4"
      >
        <v-list-item
          v-for="extension in extensions"
          :key="extension.file"
          :title="extension.name"
          class="px-4 py-2"
        >
          <template #subtitle>
            <span v-if="extension.error" class="text-error">{{ extension.error }}</span>
            <span v-else>{{
              extension.description || t(`settings.extensions.types.${extension.type}`)
            }}</span>
            <div v-if="extension.matches">
              {{ t('settings.extensions.runsOn', { websites: extension.matches.join(', ') }) }}
            </div>
          </template>
          <template #append>
            <v-btn
              v-if="extension.type === 'userScript' && !extension.error"
              icon="mdi-download"
              size="small"
              variant="text"
              :href="userScriptUrl(extension)"
              target="_blank"
              :aria-label="t('settings.extensions.install', { name: extension.name })"
            />
            <v-btn
              v-if="canUpload"
              icon="mdi-delete"
              size="small"
              variant="text"
              :disabled="saving"
              :aria-label="t('settings.extensions.remove', { name: extension.name })"
              @click="removeExtension(extension)"
            />
          </template>
        </v-list-item>
      </v-list>
      <p v-else class="text-body-2 mb-2">{{ t('settings.extensions.none') }}</p>

      <v-btn
        v-if="canUpload"
        variant="tonal"
        size="small"
        prepend-icon="mdi-upload"
        :loading="saving"
        @click="fileInput?.click()"
      >
        {{ t('settings.extensions.add') }}
      </v-btn>
      <p v-else-if="loaded" class="text-caption text-medium-emphasis mb-0">
        {{ t('settings.extensions.loginRequired') }}
      </p>
      <input
        ref="fileInput"
        type="file"
        accept=".json,.js"
        style="display: none"
        @change="onFileSelected"
      />
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ExtensionInfo, ExtensionList } from '@shared/types/extensions';
import { useSnackbar } from '../../composables';
import api from '../../services/api';
import { userScriptUrl } from '../../utils/userScriptUrl';

const { t } = useI18n();
const { showSnackbar } = useSnackbar();

const extensions = ref<ExtensionInfo[]>([]);
const canUpload = ref(false);
const loaded = ref(false);
const saving = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

async function loadExtensions(): Promise<void> {
  const response = await api.get('/extensions');
  const list: ExtensionList = response.data.data;
  extensions.value = list.extensions;
  canUpload.value = list.canUpload;
  loaded.value = true;
}

async function change(action: () => Promise<string>): Promise<void> {
  saving.value = true;
  try {
    const message = await action();
    await loadExtensions();
    showSnackbar(message, 'success');
  } catch (error) {
    showSnackbar(error instanceof Error ? error.message : t('settings.extensions.failed'), 'error');
  } finally {
    saving.value = false;
  }
}

async function onFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) {
    await change(async () => {
      const content = await file.text();
      const response = await api.post('/extensions', { file: file.name, content });
      return t('settings.extensions.saved', { name: response.data.data.name });
    });
  }
  // The same file can be chosen again after a correction
  input.value = '';
}

const removeExtension = ({ file, name }: ExtensionInfo): Promise<void> =>
  change(async () => {
    await api.delete(`/extensions/${encodeURIComponent(file)}`);
    return t('settings.extensions.removed', { name });
  });

onMounted(() => loadExtensions().catch(() => undefined));
</script>

<style scoped>
.extension-list .v-list-item + .v-list-item {
  border-top: thin solid rgba(var(--v-border-color), var(--v-border-opacity));
}

/* Show the websites of a user script completely */
:deep(.v-list-item-subtitle) {
  display: block;
  overflow: visible;
  white-space: normal;
  overflow-wrap: anywhere;
}
</style>
