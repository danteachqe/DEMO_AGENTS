import { Locator, Page } from '@playwright/test';
import { BasePage } from './BasePage';

export class ConfirmationPage extends BasePage {
  readonly heading: Locator;
  readonly detailRows: Locator;

  constructor(page: Page) {
    super(page);
    this.heading = page.locator('h1');
    this.detailRows = page.locator('table.table tbody tr');
  }

  detailValue(label: string): Locator {
    return this.detailRows
      .filter({ has: this.page.locator('td:nth-child(1)', { hasText: this.exactText(label) }) })
      .locator('td:nth-child(2)');
  }
}
