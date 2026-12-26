<template>
  <div class="tool-view">
    <!-- Wizard Stepper -->
    <WizardStepper
      v-model="currentStep"
      :steps="wizardSteps"
      :can-proceed="canProceed"
      :loading="stepLoading"
      :disabled="matching || applying"
      :next-button-text="nextButtonText"
      :status-message="statusMessage"
      :status-color="statusColor"
      @next="onStepNext"
      @reset="onReset"
    >
      <!-- Step 1: Upload Purchases -->
      <template #content-1>
        <div class="step-1-content">
          <!-- Row 1: File Upload -->
          <FileUploadCard
            v-model:file="uploadFile"
            :title="t('views.purchases.steps.uploadFiles.title')"
            accept=".csv,.json"
            multiple
            file-icon="mdi-file-multiple"
            :accept-label="t('views.purchases.acceptLabel')"
            :loading="uploading"
            @upload="uploadFiles"
          />

          <UserScriptList output="purchases" class="flex-0-0" />

          <v-alert
            v-if="skippedFiles.length > 0"
            type="warning"
            variant="tonal"
            density="compact"
            class="flex-0-0"
          >
            {{ t('views.purchases.skippedFiles') }}
            <ul class="pl-4">
              <li v-for="(file, index) in skippedFiles" :key="index">
                {{ file.fileName }}: {{ file.error }}
              </li>
            </ul>
          </v-alert>

          <!-- Row 2: Purchases Preview Table -->
          <v-card rounded="lg" class="preview-card data-preview-card">
            <v-card-title class="d-flex align-center justify-space-between py-2">
              <div class="d-flex align-center">
                <v-icon class="mr-2">mdi-cart-outline</v-icon>
                {{ t('views.purchases.preview') }}
              </div>
              <v-chip
                v-if="loadedPurchases.length > 0"
                size="small"
                color="success"
                variant="tonal"
              >
                <v-icon start size="small">mdi-swap-horizontal</v-icon>
                {{ t('views.purchases.count', { count: loadedPurchases.length }) }}
              </v-chip>
            </v-card-title>
            <v-card-text>
              <EmptyState
                v-if="loadedPurchases.length === 0"
                icon="mdi-cart-off"
                :title="t('views.purchases.noneLoaded')"
                :subtitle="t('views.purchases.uploadFileToPreview')"
              />
              <template v-else>
                <div class="preview-table-container">
                  <v-table density="compact" class="preview-table">
                    <thead>
                      <tr>
                        <th>{{ t('common.labels.date') }}</th>
                        <th>{{ t('views.purchases.shop') }}</th>
                        <th>{{ t('common.labels.items') }}</th>
                        <th>{{ t('common.labels.provider') }}</th>
                        <th class="text-right">{{ t('common.labels.total') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="purchase in previewPurchases" :key="getPurchaseIdentity(purchase)">
                        <td class="text-no-wrap">{{ formatPurchaseDate(purchase) }}</td>
                        <td class="text-truncate" style="max-width: 200px">
                          {{ purchase.merchant || purchase.provider }}
                        </td>
                        <td class="text-truncate" style="max-width: 300px">
                          {{ purchase.items?.map(({ name }) => name).join(', ') || '—' }}
                        </td>
                        <td class="text-no-wrap">{{ purchase.provider }}</td>
                        <td class="text-right text-no-wrap font-weight-medium">
                          {{ formatCurrency(purchase.total, purchase.currency) }}
                        </td>
                      </tr>
                    </tbody>
                  </v-table>
                </div>
                <div
                  v-if="loadedPurchases.length > 10"
                  class="text-center text-caption text-medium-emphasis pt-3"
                >
                  {{ t('common.labels.showingFirst', { count: loadedPurchases.length }) }}
                </div>
              </template>
            </v-card-text>
          </v-card>
        </div>
      </template>

      <!-- Step 2: Configure Date Range -->
      <template #content-2>
        <DateRangeStep
          v-model:start-date="startDate"
          v-model:end-date="endDate"
          :transactions="preview.transactions.value"
          :count="preview.count.value ?? 0"
          :loading="preview.fetching.value || preview.loadingMore.value"
          :loading-text="t('common.status.fetchingTransactions')"
          @change="debouncedFetchTransactions"
          @load-more="loadMoreTransactions"
          @refresh="preview.refresh()"
        >
          <template #options>
            <v-checkbox
              v-model="excludeProcessed"
              :label="t('common.labels.hideAlreadyProcessed')"
              :hint="t('views.purchases.alreadyProcessedHint')"
              persistent-hint
              hide-details="auto"
              density="compact"
              class="mt-2"
              @update:model-value="debouncedFetchTransactions"
            />
          </template>
        </DateRangeStep>
      </template>

      <!-- Step 3: Match & Review Results -->
      <template #content-3>
        <!-- Progress Bar (shown during matching) -->
        <ProgressCard
          :show="matching"
          :current="progress.current.value"
          :total="progress.total.value"
          :message="progress.message.value"
          icon="mdi-cart-outline"
        />

        <!-- Empty State -->
        <EmptyState
          v-if="!matching && matchResults.length === 0"
          icon="mdi-magnify"
          :title="t('common.messages.readyToMatch')"
          :subtitle="t('common.messages.clickToMatchPurchases')"
        />

        <!-- Results -->
        <template v-else-if="matchResults.length > 0">
          <!-- Summary Card -->
          <ResultsSummaryCard
            class="manual-match-summary"
            :stats="[
              {
                icon: 'mdi-check',
                label: t('common.labels.countMatches', { count: matchedCount }),
                color: 'success',
              },
              {
                icon: 'mdi-help',
                label: t('common.labels.countUnmatched', { count: unmatchedCount }),
                color: 'grey',
              },
            ]"
            :show-select-all="matchedCount > 0"
            :selectable-count="matchedCount"
            :all-selected="allMatchesSelected"
            :selected-count="selection.selected.value.length"
            :select-all-text="t('common.labels.selectAllMatches')"
            :action-text="t('common.buttons.applySelected')"
            action-color="success"
            action-icon="mdi-check-all"
            :action-loading="applying"
            @toggle-select-all="toggleSelectAllMatches"
            @action="applySelected"
          />

          <!-- Match Results -->
          <v-card
            v-for="result in matchResults"
            :key="result.transactionId"
            rounded="lg"
            class="mb-3"
            :class="{ 'border-primary': selection.isSelected(result.transactionId) }"
          >
            <v-card-text>
              <div class="d-flex align-start">
                <v-checkbox
                  v-if="result.matchedPurchases.length > 0"
                  :model-value="selection.isSelected(result.transactionId)"
                  hide-details
                  class="mr-4 mt-0"
                  @update:model-value="selection.toggle(result.transactionId, $event ?? undefined)"
                />
                <div v-else class="mr-4" style="width: 40px" />

                <div class="flex-grow-1">
                  <div class="d-flex align-center justify-space-between mb-2">
                    <div>
                      <div class="text-subtitle-1 font-weight-medium">
                        {{ result.transaction.description }}
                      </div>
                      <div class="text-body-2 text-medium-emphasis">
                        {{ formatDate(result.transaction.date) }}
                      </div>
                    </div>
                    <div class="text-right">
                      <div class="text-h6 font-weight-bold text-error">
                        {{
                          formatCurrency(
                            parseFloat(result.transaction.amount),
                            result.transaction.currency_code
                          )
                        }}
                      </div>
                      <ConfidenceBreakdown
                        v-if="result.matchedPurchases.length > 0 && result.confidenceBreakdown"
                        :score="result.matchConfidence"
                        :items="getBreakdownItems(result.confidenceBreakdown)"
                      />
                      <ConfidenceChip
                        v-else-if="result.matchedPurchases.length > 0"
                        :score="result.matchConfidence"
                      />
                      <v-chip v-else size="small" color="grey" variant="outlined">
                        {{ t('common.labels.noMatch') }}
                      </v-chip>
                    </div>
                  </div>

                  <v-alert
                    v-if="result.relatedPayments.length > 0"
                    type="warning"
                    variant="tonal"
                    density="compact"
                    class="mb-3"
                  >
                    {{ t('views.purchases.relatedPayments') }}:
                    {{
                      result.relatedPayments
                        .map(
                          (payment) =>
                            `${formatDate(payment.date)} (${formatCurrency(payment.amount, payment.currency)})`
                        )
                        .join(', ')
                    }}
                  </v-alert>

                  <template v-if="result.matchedPurchases.length > 0">
                    <v-divider class="my-3" />

                    <v-alert
                      type="success"
                      variant="tonal"
                      density="compact"
                      class="mb-3"
                      icon="mdi-link-variant"
                    >
                      <strong>{{ t('views.purchases.matched') }}:</strong>
                      <span class="ml-2">{{
                        result.matchedPurchases
                          .map((purchase) => `${purchase.provider} ${purchase.id}`)
                          .join(', ')
                      }}</span>
                      <v-chip
                        v-if="result.matchMethod === 'manual'"
                        size="x-small"
                        color="info"
                        variant="tonal"
                        class="ml-2"
                      >
                        {{ t('common.labels.manualMatch') }}
                      </v-chip>
                    </v-alert>

                    <div class="text-subtitle-2 mb-2">{{ t('views.purchases.details') }}:</div>
                    <v-list
                      v-for="purchase in result.matchedPurchases"
                      :key="getPurchaseIdentity(purchase)"
                      density="compact"
                      class="bg-transparent"
                    >
                      <v-list-item class="px-0">
                        <template #prepend>
                          <v-icon size="small" class="mr-2">mdi-store</v-icon>
                        </template>
                        <v-list-item-title class="text-body-2">
                          {{ purchase.merchant || purchase.provider }}
                        </v-list-item-title>
                        <v-list-item-subtitle>{{
                          formatPurchaseDate(purchase)
                        }}</v-list-item-subtitle>
                      </v-list-item>
                      <v-list-item
                        v-for="(item, index) in purchase.items"
                        :key="`${getPurchaseIdentity(purchase)}-${index}`"
                        class="px-0"
                      >
                        <template #prepend>
                          <v-icon size="small" class="mr-2">mdi-shopping</v-icon>
                        </template>
                        <v-list-item-title class="text-body-2">
                          <template v-if="(item.quantity ?? 1) > 1"
                            >{{ item.quantity }} x
                          </template>
                          {{ item.name }}
                          <template v-if="item.amount !== undefined">
                            ({{ formatCurrency(item.amount, purchase.currency) }})
                          </template>
                          <v-chip v-if="item.returned" size="x-small" variant="tonal" class="ml-1">
                            {{ t('views.purchases.returned') }}
                          </v-chip>
                        </v-list-item-title>
                      </v-list-item>
                      <v-list-item class="px-0">
                        <template #prepend>
                          <v-icon size="small" class="mr-2">mdi-cash</v-icon>
                        </template>
                        <v-list-item-title class="text-body-2">
                          {{ t('common.labels.total') }}:
                          {{ formatCurrency(purchase.total, purchase.currency) }}
                          <span v-if="purchase.returns" class="text-medium-emphasis">
                            ({{ t('views.purchases.returns') }}:
                            {{ formatCurrency(purchase.returns, purchase.currency) }})
                          </span>
                        </v-list-item-title>
                      </v-list-item>
                    </v-list>

                    <v-divider class="my-3" />

                    <div class="text-subtitle-2 mb-1">
                      {{ t('views.purchases.newDescription') }}:
                    </div>
                    <v-text-field
                      v-model="customDescriptions[result.transactionId]"
                      density="compact"
                      hide-details
                      variant="outlined"
                      class="mb-3"
                    />

                    <div class="text-subtitle-2 mb-1">{{ t('views.purchases.newNotes') }}:</div>
                    <v-textarea
                      v-model="customNotes[result.transactionId]"
                      density="compact"
                      hide-details
                      variant="outlined"
                      rows="3"
                      auto-grow
                    />
                  </template>
                </div>
              </div>
            </v-card-text>
          </v-card>
        </template>
      </template>

      <template #content-4>
        <div class="manual-match-step">
          <ManualMatchBoard
            :create-button-text="t('common.buttons.createManualMatch')"
            :create-disabled="!manualMatching.canCreateManualMatch"
            :source-title="t('views.purchases.unmatchedSourceTitle')"
            :source-empty-title="t('views.purchases.unmatchedSourceEmptyTitle')"
            :source-empty-subtitle="t('views.purchases.unmatchedSourceEmptySubtitle')"
            :source-items="manualSourceItems"
            :selected-source-ids="manualMatching.selectedSourceIds.value"
            :selected-source-total="selectedTotal"
            :transaction-title="t('common.manualMatching.fireflyTransactionsTitle')"
            :transaction-empty-title="t('common.manualMatching.fireflyTransactionsEmptyTitle')"
            :transaction-empty-subtitle="
              t('common.manualMatching.fireflyTransactionsEmptySubtitle')
            "
            :transaction-items="manualTransactionItems"
            :selected-transaction-id="manualMatching.selectedTransactionId.value"
            :assignments-title="t('common.manualMatching.currentAssignmentsTitle')"
            :assignments-empty-title="t('common.manualMatching.noAssignmentsTitle')"
            :assignments="manualAssignments"
            :remove-button-text="t('common.buttons.removeManualMatch')"
            @select-source="manualMatching.selectSource"
            @select-transaction="manualMatching.selectTransaction"
            @create-match="createManualMatch"
            @remove-match="removeManualMatch"
          />
        </div>
      </template>

      <!-- Final Action Button (Match Transactions) -->
      <template #final-action>
        <FinalActionButton
          v-if="currentStep === 3"
          :has-run="hasMatched"
          :text="t('common.buttons.matchTransactions')"
          :rerun-text="t('common.buttons.rematch')"
          icon="mdi-magnify"
          rerun-icon="mdi-refresh"
          :loading="matching"
          @click="matchTransactions"
        />
        <v-btn
          v-if="currentStep === 4"
          color="success"
          prepend-icon="mdi-check-all"
          :disabled="selection.selected.value.length === 0"
          :loading="applying"
          @click="applySelected"
        >
          {{ t('common.buttons.applySelected') }} ({{ selection.selected.value.length }})
        </v-btn>
      </template>
    </WizardStepper>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed } from 'vue';
import { useI18n } from 'vue-i18n';
import api from '../services/api';
import type { BulkUpdateResult } from '@shared/types/app';
import type {
  Purchase,
  PurchaseConfidenceBreakdown,
  PurchaseMatchResult,
  SkippedFile,
} from '@shared/types/purchases';
import { MANUAL_MATCH_CONFIDENCE } from '@shared/utils/extenderMatching';
import { createPurchaseMatchResult, getPurchaseIdentity } from '@shared/utils/purchaseMatching';
import {
  WizardStepper,
  ConfidenceChip,
  ConfidenceBreakdown,
  EmptyState,
  DateRangeStep,
  ProgressCard,
  ResultsSummaryCard,
  FinalActionButton,
  FileUploadCard,
  ManualMatchBoard,
  UserScriptList,
} from '../components/common';
import type { BreakdownItem } from '../components/common/ConfidenceBreakdown.vue';
import type {
  ManualMatchBoardAssignment,
  ManualMatchBoardItem,
} from '../components/common/ManualMatchBoard.vue';
import {
  useProgress,
  useSelection,
  useTransactionPreview,
  useStreamProcessor,
  useSnackbar,
  useManualMatchAssignments,
  type StreamEvent,
  type ProgressData,
  type ValidationErrorData,
} from '../composables';
import { useUserScriptImport } from '../composables/useUserScriptImport';
import { formatCurrency, formatDate, PurchaseMatchResultSchema, validateFileSize } from '../utils';

// Same limit as the server
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const { showSnackbar } = useSnackbar();
const { t } = useI18n();

const currentStep = ref(1);
const wizardSteps = computed(() => [
  {
    title: t('views.purchases.steps.uploadFiles.title'),
    subtitle: t('views.purchases.steps.uploadFiles.subtitle'),
  },
  { title: t('common.steps.dateRange'), subtitle: t('common.steps.selectTransactionsToMatch') },
  { title: t('common.steps.matchReview'), subtitle: t('common.steps.reviewAndApplyChanges') },
  {
    title: t('common.labels.manualMatch'),
    subtitle: t('views.purchases.steps.manualMatch.subtitle'),
  },
]);

const uploadFile = ref<File[]>([]);
const uploading = ref(false);
const loadedPurchases = ref<Purchase[]>([]);
const skippedFiles = ref<SkippedFile[]>([]);
const previewPurchases = computed(() => loadedPurchases.value.slice(0, 10));

const startDate = ref<string>();
const endDate = ref<string>();
const excludeProcessed = ref(true);
const preview = useTransactionPreview();

const matching = ref(false);
const applying = ref(false);
const hasMatched = ref(false);
const matchResults = ref<PurchaseMatchResult[]>([]);
const customDescriptions = reactive<Record<string, string>>({});
const customNotes = reactive<Record<string, string>>({});

const progress = useProgress('Initializing...');
const selection = useSelection<string>();

const matchedResults = computed(() =>
  matchResults.value.filter((result) => result.matchedPurchases.length > 0)
);
const unmatchedResults = computed(() =>
  matchResults.value.filter((result) => result.matchedPurchases.length === 0)
);
const matchedCount = computed(() => matchedResults.value.length);
const unmatchedCount = computed(() => unmatchedResults.value.length);

const manualMatching = useManualMatchAssignments<Purchase, PurchaseMatchResult>({
  sourceItems: loadedPurchases,
  matchResults,
  customDescriptions,
  customNotes,
  allowMultipleSources: true,
  adapter: {
    getSourceId: getPurchaseIdentity,
    getMatchedSources: (result) => result.matchedPurchases,
    isMatched: (result) => result.matchedPurchases.length > 0,
    isManualMatch: (result) => result.matchMethod === 'manual',
    createManualResult: ({ transactionId, transaction, sources }) =>
      createPurchaseMatchResult({
        transactionId,
        transaction,
        matchedPurchases: sources,
        matchConfidence: MANUAL_MATCH_CONFIDENCE,
        matchMethod: 'manual',
      }),
    createUnmatchedResult: ({ transactionId, transaction }) =>
      createPurchaseMatchResult({
        transactionId,
        transaction,
        matchedPurchases: [],
      }),
  },
});

const allMatchesSelected = computed(
  () =>
    matchedResults.value.length > 0 &&
    matchedResults.value.every((result) => selection.isSelected(result.transactionId))
);

const manualSourceItems = computed<ManualMatchBoardItem[]>(() =>
  manualMatching.unmatchedSourceItems.value.map((purchase) => ({
    id: getPurchaseIdentity(purchase),
    title: getTitle(purchase),
    subtitle: getSubtitle(purchase),
    amount: formatCurrency(purchase.total, purchase.currency),
    lines: [...new Set(purchase.items?.map(({ name }) => name))],
  }))
);

const selectedTotal = computed(() => {
  const purchases = manualMatching.selectedSources.value;
  const currency = purchases[0]?.currency;
  // Amounts in different currencies have no meaningful sum
  if (!currency || purchases.some((purchase) => purchase.currency !== currency)) {
    return undefined;
  }

  return formatCurrency(
    purchases.reduce((sum, purchase) => sum + purchase.total, 0),
    currency
  );
});

const manualTransactionItems = computed<ManualMatchBoardItem[]>(() =>
  manualMatching.unmatchedTransactions.value.map((result) => {
    const split = result.transaction;
    const lines = [split.destination_name || split.source_name].filter(Boolean);

    return {
      id: result.transactionId,
      title: split.description,
      subtitle: formatDate(split.date),
      amount: formatCurrency(parseFloat(split.amount), split.currency_code),
      lines,
    };
  })
);

const manualAssignments = computed<ManualMatchBoardAssignment[]>(() =>
  manualMatching.manualMatches.value.map((result) => ({
    id: result.transactionId,
    sourceTitle: result.matchedPurchases.map(getTitle).join(', '),
    sourceSubtitle: result.matchedPurchases.map(getSubtitle).join(', '),
    transactionTitle: result.transaction.description,
    transactionSubtitle: formatDate(result.transaction.date),
  }))
);

const canProceed = computed(() => {
  switch (currentStep.value) {
    case 1:
      return loadedPurchases.value.length > 0;
    case 2:
      return preview.count.value !== null && preview.count.value > 0;
    default:
      return true;
  }
});

const stepLoading = computed(() => {
  switch (currentStep.value) {
    case 1:
      return uploading.value;
    case 2:
      return preview.fetching.value;
    default:
      return false;
  }
});

const nextButtonText = computed(() => {
  switch (currentStep.value) {
    case 1:
      return t('views.purchases.buttons.configureDateRange');
    case 2:
      return t('common.buttons.matchTransactions');
    case 3:
      return t('common.buttons.manualMatching');
    default:
      return t('common.buttons.next');
  }
});

const statusMessage = computed(() => {
  if (currentStep.value === 1) {
    return loadedPurchases.value.length > 0
      ? t('views.purchases.count', { count: loadedPurchases.value.length })
      : '';
  }

  if (currentStep.value === 2) {
    if (preview.fetching.value) return t('common.messages.fetching');
    if (preview.count.value === null) return '';
    if (preview.count.value === 0) return t('common.messages.noTransactionsFound');
    return t('common.labels.countTransactions', { count: preview.count.value });
  }

  if ((currentStep.value === 3 || currentStep.value === 4) && matchResults.value.length > 0) {
    return t('views.purchases.messages.matchesFound', {
      matches: matchedCount.value,
      total: matchResults.value.length,
    });
  }

  return '';
});

const statusColor = computed(() => {
  if (currentStep.value === 1) {
    return loadedPurchases.value.length > 0 ? 'success' : '';
  }

  if (currentStep.value === 2 && preview.count.value !== null) {
    return preview.count.value > 0 ? 'success' : 'warning';
  }

  if ((currentStep.value === 3 || currentStep.value === 4) && matchResults.value.length > 0) {
    return matchedCount.value > 0 ? 'success' : 'warning';
  }

  return '';
});

let debounceTimer: ReturnType<typeof setTimeout> | null = null;

function debouncedFetchTransactions() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    fetchTransactionCount();
  }, 500);
}

async function fetchTransactionCount() {
  await preview.fetchCount('/purchases/count-transactions', {
    startDate: startDate.value,
    endDate: endDate.value,
    excludeProcessed: excludeProcessed.value,
    extra: `excludeProcessed-${excludeProcessed.value}`,
  });
}

async function loadMoreTransactions() {
  await preview.loadMore('/purchases/count-transactions', {
    startDate: startDate.value,
    endDate: endDate.value,
    excludeProcessed: excludeProcessed.value,
  });
}

async function uploadFiles(fileOrFiles: File | File[] | null) {
  const files = Array.isArray(fileOrFiles) ? fileOrFiles : fileOrFiles ? [fileOrFiles] : [];
  if (files.length === 0) return;

  for (const file of files) {
    const sizeValidation = validateFileSize(file, MAX_UPLOAD_BYTES);
    if (!sizeValidation.valid) {
      showSnackbar(`${file.name}: ${sizeValidation.error}`, 'error');
      return;
    }
  }

  uploading.value = true;

  try {
    const formData = new FormData();
    files.forEach((file) => formData.append('files', file));

    const response = await api.post('/purchases/upload', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });

    loadedPurchases.value = response.data.data.purchases;
    skippedFiles.value = response.data.data.skipped;
    manualMatching.resetAll();
    showSnackbar(
      t('views.purchases.messages.purchasesLoaded', { count: loadedPurchases.value.length }),
      loadedPurchases.value.length > 0 ? 'success' : 'warning'
    );
  } catch (error) {
    console.error('Upload error:', error);
    showSnackbar(
      error instanceof Error ? error.message : t('views.purchases.messages.failedToUpload'),
      'error'
    );
  } finally {
    uploading.value = false;
    uploadFile.value = [];
  }
}

// A user script on the website of a shop passed its file on
useUserScriptImport('purchases', uploadFiles);

function onStepNext(step: number) {
  if (step === 2) {
    if (startDate.value || endDate.value) {
      fetchTransactionCount();
    }
  } else if (step === 3) {
    matchTransactions();
  }
}

async function onReset() {
  try {
    await api.delete('/purchases');
  } catch {
    // Ignore errors on reset
  }

  currentStep.value = 1;
  uploadFile.value = [];
  loadedPurchases.value = [];
  skippedFiles.value = [];
  startDate.value = undefined;
  endDate.value = undefined;
  excludeProcessed.value = true;
  preview.reset();
  progress.reset();
  selection.clear();
  matching.value = false;
  hasMatched.value = false;
  matchResults.value = [];
  manualMatching.resetAll();
  Object.keys(customDescriptions).forEach((key) => delete customDescriptions[key]);
  Object.keys(customNotes).forEach((key) => delete customNotes[key]);
}

const { processStream } = useStreamProcessor();
const validationErrorCount = ref(0);

function handleStreamEvent(
  event: StreamEvent<PurchaseMatchResult | ProgressData | ValidationErrorData | { error: string }>
) {
  switch (event.type) {
    case 'progress': {
      const progressData = event.data as ProgressData;
      progress.update(progressData.current || 0, progressData.total || 0);
      progress.message.value =
        progressData.message ||
        t('common.messages.matchingTransaction', {
          current: progressData.current,
          total: progressData.total,
        });
      break;
    }
    case 'result': {
      const result = event.data as PurchaseMatchResult;
      if (result && result.transactionId) {
        matchResults.value.push(result);
        if (result.matchedPurchases.length > 0) {
          customDescriptions[result.transactionId] = result.suggestedDescription || '';
          customNotes[result.transactionId] = result.suggestedNotes || '';
        }
        matchResults.value.sort((a, b) => b.matchConfidence - a.matchConfidence);
      }
      break;
    }
    case 'validation-error':
      validationErrorCount.value++;
      break;
    case 'error': {
      const errorData = event.data as { error: string };
      showSnackbar(errorData?.error || t('common.errors.anErrorOccurred'), 'error');
      break;
    }
    case 'complete':
      progress.message.value = t('common.messages.complete');
      break;
  }
}

async function matchTransactions() {
  matching.value = true;
  matchResults.value = [];
  selection.clear();
  progress.reset();
  validationErrorCount.value = 0;
  progress.message.value = 'Connecting...';
  manualMatching.resetSelections();
  Object.keys(customDescriptions).forEach((key) => delete customDescriptions[key]);
  Object.keys(customNotes).forEach((key) => delete customNotes[key]);

  try {
    await processStream(
      '/api/purchases/stream-match',
      {
        startDate: startDate.value,
        endDate: endDate.value,
        excludeProcessed: excludeProcessed.value,
      },
      handleStreamEvent,
      { includeSession: true, resultSchema: PurchaseMatchResultSchema }
    );

    hasMatched.value = true;
    if (validationErrorCount.value > 0) {
      showSnackbar(
        t('common.messages.itemsSkipped', { count: validationErrorCount.value }),
        'warning'
      );
    } else if (matchedCount.value > 0) {
      showSnackbar(
        t('views.purchases.messages.matchesFound', {
          matches: matchedCount.value,
          total: matchResults.value.length,
        }),
        'info'
      );
    }
  } catch (error) {
    showSnackbar(
      error instanceof Error ? error.message : t('common.errors.failedToMatchTransactions'),
      'error'
    );
  } finally {
    matching.value = false;
  }
}

function toggleSelectAllMatches() {
  selection.toggleAll(matchedResults.value.map((result) => result.transactionId));
}

function createManualMatch() {
  const transactionId = manualMatching.createManualMatch();
  if (!transactionId) {
    return;
  }

  selection.toggle(transactionId, true);
  showSnackbar(t('views.purchases.messages.manualMatchCreated'), 'success');
}

function removeManualMatch(transactionId: string) {
  manualMatching.removeManualMatch(transactionId);
  selection.toggle(transactionId, false);
  showSnackbar(t('views.purchases.messages.manualMatchRemoved'), 'info');
}

async function applySelected() {
  applying.value = true;
  try {
    const matches = matchResults.value
      .filter(
        (result) => selection.isSelected(result.transactionId) && result.matchedPurchases.length > 0
      )
      .map((result) => ({
        transactionId: result.transactionId,
        journalId: result.transaction.transaction_journal_id,
        newDescription: customDescriptions[result.transactionId] || result.suggestedDescription,
        newNotes: customNotes[result.transactionId] || result.suggestedNotes,
        providers: [...new Set(result.matchedPurchases.map(({ provider }) => provider))],
      }));

    const response = await api.post('/purchases/apply', { matches });
    const result: BulkUpdateResult = response.data.data;

    showSnackbar(
      result.failed.length > 0
        ? t('views.purchases.messages.descriptionsUpdatedWithFailed', {
            successful: result.successful.length,
            failed: result.failed.length,
          })
        : t('views.purchases.messages.descriptionsUpdated', {
            successful: result.successful.length,
          }),
      result.failed.length > 0 ? 'warning' : 'success'
    );

    manualMatching.markApplied(result.successful);
    for (const transactionId of result.successful) {
      delete customDescriptions[transactionId];
      delete customNotes[transactionId];
    }
    matchResults.value = matchResults.value.filter(
      (resultItem) => !result.successful.includes(resultItem.transactionId)
    );
    selection.clear();
  } catch (error) {
    showSnackbar(
      error instanceof Error ? error.message : t('common.errors.failedToApplyDescriptions'),
      'error'
    );
  } finally {
    applying.value = false;
  }
}

const formatPurchaseDate = ({ date }: Purchase): string => (date ? formatDate(date) : '');

const getTitle = ({ merchant, provider }: Purchase): string => merchant || provider;

const getSubtitle = (purchase: Purchase): string =>
  [formatPurchaseDate(purchase), purchase.provider, purchase.id].filter(Boolean).join(' • ');

function getBreakdownItems(breakdown: PurchaseConfidenceBreakdown): BreakdownItem[] {
  return [
    {
      label: t('views.purchases.confidenceBreakdown.reference'),
      value: breakdown.referenceMatch,
      max: 0.9,
    },
    {
      label: t('views.purchases.confidenceBreakdown.amountMatch'),
      value: breakdown.amountMatch,
      max: breakdown.referenceMatch > 0 ? 0.1 : 0.7,
    },
    {
      label: t('views.purchases.confidenceBreakdown.dateProximity'),
      value: breakdown.dateProximity,
      max: 0.1,
    },
    {
      label: t('views.purchases.confidenceBreakdown.nameMatch'),
      value: breakdown.nameMatch,
      max: 0.4,
    },
  ];
}
</script>

<style scoped>
.tool-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 16px;
}

.border-primary {
  border: 2px solid rgb(var(--v-theme-primary)) !important;
}

.cursor-pointer {
  cursor: pointer;
}

.confidence-breakdown {
  min-width: 180px;
  font-size: 0.85rem;
}

/* Step 1 layout */
.step-1-content {
  display: flex;
  flex-direction: column;
  height: 100%;
  gap: 16px;
}

/* Preview card fills remaining space */
.preview-card {
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.preview-card :deep(.v-card-text) {
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.preview-card .preview-table-container {
  flex: 1;
}

.data-preview-card {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 200px;
}

.preview-table-container {
  overflow-y: auto;
  border: 1px solid rgba(var(--v-border-color), 0.2);
  border-radius: 8px;
}

.preview-table {
  min-width: 100%;
}

.preview-table th {
  position: sticky;
  top: 0;
  background: rgb(var(--v-theme-surface));
  border-bottom: 1px solid rgba(var(--v-border-color), 0.3);
  z-index: 1;
  color: rgb(var(--v-theme-primary));
  font-weight: 600;
}

.preview-table td {
  max-width: 200px;
}

.manual-match-step {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

/* Same breakpoint as in ManualMatchBoard */
@media (max-width: 1260px) {
  .manual-match-step {
    height: auto;
    overflow: visible;
  }
}
</style>
