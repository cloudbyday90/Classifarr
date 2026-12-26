<!-- Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 -->
<template>
  <section
    class="library-contents"
    aria-labelledby="library-contents-heading"
  >
    <h3 id="library-contents-heading">
      Scoring from library contents
    </h3>
    <p>
      Classifarr can choose a library by what your libraries already hold. It tests this in the background on titles you have,
      and counts how often it picks a library that has the title. Titles are placed because of it only in libraries where you turned
      placement from contents on.
    </p>
    <p role="status">
      {{ status }}
    </p>
    <ContentsPlacementOverview :check="check" />
    <p v-if="similarTitleData">
      {{ similarTitleData }}.
    </p>
    <div
      v-if="mediaTypes.length"
      class="media-types"
    >
      <section
        v-for="entry in mediaTypes"
        :key="entry.mediaType"
        :aria-labelledby="`library-contents-${entry.mediaType}`"
      >
        <h4 :id="`library-contents-${entry.mediaType}`">
          {{ entry.title }}
        </h4>
        <p v-if="entry.state">
          {{ entry.state }}.
        </p>
        <p v-if="entry.testedAt">
          {{ entry.state ? 'The results below are from' : 'Last tested' }}
          <time :datetime="entry.testedAt">{{ formatTime(entry.testedAt) }}</time>.
          <template v-if="entry.confirmedAt">
            Nothing had changed at the last check, <time :datetime="entry.confirmedAt">{{ formatTime(entry.confirmedAt) }}</time>.
          </template>
        </p>
        <template
          v-for="table in entry.tables"
          :key="table.caption"
        >
          <table>
            <caption>{{ table.caption }}</caption>
            <thead>
              <tr>
                <th scope="col">
                  Method
                </th>
                <th scope="col">
                  Right library
                </th>
                <th scope="col">
                  Average per library
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in table.rows"
                :key="row.label"
              >
                <th scope="row">
                  {{ row.label }}
                </th>
                <td>{{ row.right }}</td>
                <td>{{ row.average }}</td>
              </tr>
            </tbody>
          </table>
          <p
            v-for="note in table.notes"
            :key="note"
          >
            {{ note }}
          </p>
        </template>
        <p
          v-for="fact in entry.facts"
          :key="fact"
        >
          {{ fact }}
        </p>
      </section>
    </div>
    <p
      v-if="mediaTypes.some(({ tables }) => tables.length)"
      class="note"
    >
      The average per library counts every library the same, so a large one can't hide a small one.
      A strong match is a title that the scoring is sure enough about.
      <RouterLink
        to="/libraries"
        class="inline-link"
      >
        See the result for each library
      </RouterLink>
    </p>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import ContentsPlacementOverview from './ContentsPlacementOverview.vue'
import { describeMediaType, describeSimilarTitleData } from '@/utils/libraryContentsCheck'

const props = defineProps({
  check: { type: Object, default: null },
  loading: Boolean,
  failed: Boolean,
})
const mediaTypes = computed(() => props.check?.mediaTypes.map(describeMediaType) ?? [])
const similarTitleData = computed(() => describeSimilarTitleData(props.check))
const status = computed(() => {
  if (props.failed) return "The results can't be loaded right now. They will be loaded again automatically."
  return props.loading && !props.check ? 'Loading the results…' : ''
})
const formatTime = value => new Date(value).toLocaleString()
</script>

<style scoped>
.library-contents { margin-top: .75rem; }
h3, h4 { font-weight: 600; }
p { margin-top: .4rem; font-size: .875rem; line-height: 1.5; overflow-wrap: anywhere; }
p:empty { display: none; }
.note { color: #cbd5e1; }
.media-types { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(26rem, 100%), 1fr)); gap: 1rem 2rem; margin-top: .75rem; }
.media-types > section { min-width: 0; }
table { width: 100%; table-layout: fixed; margin-top: .75rem; font-size: .875rem; line-height: 1.4; }
caption { padding-bottom: .25rem; color: #cbd5e1; text-align: left; }
th, td { padding: .35rem .75rem .35rem 0; text-align: left; vertical-align: top; }
thead th { border-bottom: 1px solid #475569; font-weight: 600; }
thead th:first-child { width: 46%; }
tbody th { font-weight: 400; overflow-wrap: anywhere; }
td { font-variant-numeric: tabular-nums; }
a { color: #bfdbfe; text-decoration: underline; }
</style>
