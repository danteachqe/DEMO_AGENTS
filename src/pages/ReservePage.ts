import { Locator, Page } from '@playwright/test';
import { BasePage } from './BasePage';

export class ReservePage extends BasePage {
  readonly heading: Locator;
  readonly flightRows: Locator;

  constructor(page: Page) {
    super(page);
    this.heading = page.locator('h3');
    this.flightRows = page.locator('table tbody tr');
  }

  flightRow(flightNumber: string): Locator {
    return this.flightRows.filter({
      has: this.page.locator('td').filter({ hasText: this.exactText(flightNumber) }),
    });
  }

  async chooseFlight(flightNumber: string): Promise<void> {
    await this.flightRow(flightNumber).getByRole('button', { name: 'Choose This Flight' }).click();
    await this.waitForPageLoad();
  }
}
