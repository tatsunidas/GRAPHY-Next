/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "keyImage." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "keyImage.toggle": "Mark / unmark key image (K)",
  "keyImage.next": "Next key image (])",
  "keyImage.prev": "Previous key image ([)",
  "keyImage.badge": "Key image (registered in the report)",
  "keyImage.addedAt": "Added to key images: {{series}} / Instance #{{number}} ({{n}})",
  "keyImage.addedAtFrame": "Added to key images: {{series}} / Instance #{{number}}, frame {{frame}} ({{n}})",
  "keyImage.removedAt": "Removed from key images: {{series}} / Instance #{{number}} ({{n}})",
  "keyImage.removedAtFrame": "Removed from key images: {{series}} / Instance #{{number}}, frame {{frame}} ({{n}})",
  "keyImage.finalOnly": "This study's report is finalized, so key images are left unchanged.",
  "keyImage.failed": "Could not update key images: {{msg}}",
  "keyImage.unavailable": "Key images are not available in this view (video, reformat, or ThickSlab).",
  "keyImage.none": "This study has no key images.",
  "keyImage.noNext": "No more key images ahead.",
  "keyImage.pickTile": "Click the tile (its image or header) you want to use for key images.",
  "keyImage.movedSeries": "Key image: moved to series {{name}}.",
  "keyImage.openTimeout": "Opening the next series is taking too long. Please try again.",
  "keyImage.noPrev": "No more key images behind.",
};
export default dict;
