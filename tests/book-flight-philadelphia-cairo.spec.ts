import { test, expect } from '@playwright/test';
import { HomePage } from '../src/pages/HomePage';
import { ReservePage } from '../src/pages/ReservePage';
import { PurchasePage } from '../src/pages/PurchasePage';
import { ConfirmationPage } from '../src/pages/ConfirmationPage';
import data from '../data/book-flight-philadelphia-cairo.json';

test.describe('TC-book-flight-philadelphia-cairo', () => {
  test('books flight 9696 from Philadelphia to Cairo with American Express and Remember me', async ({ page }) => {
    const home = new HomePage(page);
    const reserve = new ReservePage(page);
    const purchase = new PurchasePage(page);
    const confirmation = new ConfirmationPage(page);

    await test.step('1. Open the home page', async () => {
      await home.open();
      await expect(home.heading).toHaveText(data.homeHeading);
    });

    await test.step('2. Select departure city', async () => {
      await home.selectDeparture(data.departureCity);
      await expect(home.departureSelect).toHaveValue(data.departureCity);
    });

    await test.step('3. Select destination city', async () => {
      await home.selectDestination(data.destinationCity);
      await expect(home.destinationSelect).toHaveValue(data.destinationCity);
    });

    await test.step('4. Find flights', async () => {
      await home.findFlights();
      await expect(reserve.heading).toHaveText(data.reserveHeading);
    });

    await test.step('5. Locate the flight by number', async () => {
      const row = reserve.flightRow(data.flight.flightNumber);
      await expect(row).toHaveCount(1);
      await expect(row).toContainText(data.flight.airline);
      await expect(row).toContainText(data.flight.price);
    });

    await test.step('6. Choose the flight', async () => {
      await reserve.chooseFlight(data.flight.flightNumber);
      await expect(page).toHaveTitle(data.purchaseTitle);
    });

    await test.step('7. Enter passenger details', async () => {
      await purchase.fillPassengerDetails(data.passenger);
      await expect(purchase.nameInput).toHaveValue(data.passenger.name);
      await expect(purchase.addressInput).toHaveValue(data.passenger.address);
      await expect(purchase.cityInput).toHaveValue(data.passenger.city);
      await expect(purchase.stateInput).toHaveValue(data.passenger.state);
      await expect(purchase.zipCodeInput).toHaveValue(data.passenger.zipCode);
    });

    await test.step('8. Select card type', async () => {
      await purchase.selectCardType(data.card.type);
      await expect(purchase.cardTypeSelect).toHaveValue(data.card.type);
    });

    await test.step('9. Enter card details', async () => {
      await purchase.fillCardDetails(data.card);
      await expect(purchase.cardNumberInput).toHaveValue(data.card.number);
      await expect(purchase.cardMonthInput).toHaveValue(data.card.month);
      await expect(purchase.cardYearInput).toHaveValue(data.card.year);
      await expect(purchase.nameOnCardInput).toHaveValue(data.card.nameOnCard);
    });

    await test.step('10. Set "Remember me"', async () => {
      await purchase.setRememberMe(data.rememberMe);
      await expect(purchase.rememberMeCheckbox).toBeChecked({ checked: data.rememberMe });
    });

    await test.step('11. Purchase the flight', async () => {
      await purchase.purchaseFlight();
      await expect(page).toHaveTitle(data.confirmation.title);
    });

    await test.step('12. Verify the confirmation', async () => {
      await expect(confirmation.heading).toHaveText(data.confirmation.heading);
      await expect(confirmation.detailValue(data.confirmation.statusLabel)).toHaveText(data.confirmation.status);
      await expect(confirmation.detailValue(data.confirmation.idLabel)).not.toBeEmpty();
    });
  });
});
