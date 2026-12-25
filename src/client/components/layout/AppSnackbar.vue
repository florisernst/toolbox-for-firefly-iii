<template>
  <v-snackbar
    v-model="snackbarStore.visible"
    :color="snackbarStore.color"
    :timeout="effectiveTimeout"
    :transition="pageVisible ? undefined : false"
    location="bottom right"
  >
    <div class="d-flex align-center">
      <v-icon class="mr-2">{{ snackbarStore.icon }}</v-icon>
      {{ snackbarStore.message }}
    </div>

    <template #actions>
      <v-btn variant="text" @click="snackbarStore.hide()">{{ t('common.buttons.close') }}</v-btn>
    </template>
  </v-snackbar>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useSnackbarStore } from '../../stores/snackbar';

const { t } = useI18n();
const snackbarStore = useSnackbarStore();

// Browsers (notably Firefox) may never finish the snackbar's enter/leave
// transition while the tab is in the background. The snackbar then stays on
// screen as a detached element whose close button and timeout no longer work.
// While the tab is hidden we therefore pause the countdown and skip the
// transition; the countdown restarts once the tab is visible again.
const pageVisible = ref(document.visibilityState !== 'hidden');

function onVisibilityChange() {
  pageVisible.value = document.visibilityState !== 'hidden';
}

onMounted(() => document.addEventListener('visibilitychange', onVisibilityChange));
onBeforeUnmount(() => document.removeEventListener('visibilitychange', onVisibilityChange));

const effectiveTimeout = computed(() => (pageVisible.value ? snackbarStore.timeout : -1));
</script>
