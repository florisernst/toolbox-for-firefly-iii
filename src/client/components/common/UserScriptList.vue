<template>
  <v-alert v-if="scripts.length > 0" type="info" variant="tonal" density="compact">
    {{ t('common.userScripts.description') }}
    <div class="d-flex flex-wrap ga-2 mt-2">
      <v-btn
        v-for="script in scripts"
        :key="script.file"
        :href="userScriptUrl(script)"
        target="_blank"
        size="small"
        variant="tonal"
        prepend-icon="mdi-download"
      >
        {{ script.name }}
      </v-btn>
    </div>
  </v-alert>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ExtensionInfo, UserScriptOutput } from '@shared/types/extensions';
import api from '../../services/api';
import { userScriptUrl } from '../../utils/userScriptUrl';

const props = defineProps<{
  /** Only show scripts that make such files, or do not say what they make */
  output: UserScriptOutput;
}>();

const { t } = useI18n();
const scripts = ref<ExtensionInfo[]>([]);

onMounted(async () => {
  try {
    const response = await api.get('/extensions');
    const extensions: ExtensionInfo[] = response.data.data.extensions;
    scripts.value = extensions.filter(
      ({ type, error, outputs }) =>
        type === 'userScript' && !error && (outputs?.includes(props.output) ?? true)
    );
  } catch {
    // The page works without the scripts
  }
});
</script>
