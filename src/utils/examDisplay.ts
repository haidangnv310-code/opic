/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { ExamItem } from '../types/opic';

/**
 * Returns a strictly topic-blind progress label for the live exam room so
 * the learner is NOT shown topic names, categories, or rolePlay scenario titles while speaking.
 */
export function getBlindExamSlotLabel(item: Pick<ExamItem, 'role'>): string {
  switch (item.role) {
    case 'Q1_INTRO':
      return 'Phần mở đầu';
    case 'RP_INFO':
      return 'Tình huống nhập vai (1/3)';
    case 'RP_SOLUTION':
      return 'Tình huống nhập vai (2/3)';
    case 'RP_EXP':
      return 'Tình huống nhập vai (3/3)';
    case 'EXTRA_COMPARISON':
    case 'EXTRA_PAST':
      return 'Câu hỏi mở rộng';
    case 'MAIN_A':
    case 'MAIN_B':
    case 'MAIN_C':
    case 'EXTERNAL_COMBO':
    default:
      return 'Phỏng vấn trực tiếp';
  }
}
