# Book a Flight with American Express (End-to-End)

**Test ID:** TC-book-flight-amex
**Priority:** High
**Type:** Positive

## What We Are Testing
A guest books a flight from Boston to Rome end-to-end on BlazeDemo, paying with an American
Express card and opting in to "Remember me", and reaches the purchase confirmation page.

## Preconditions
- BlazeDemo is reachable at `BASE_URL` (`config/.env`)
- No login required; the user starts on the home page

## Pages in the journey
1. Home (`/`) — choose departure and destination
2. Reserve (`/reserve.php`) — choose a flight
3. Purchase (`/purchase.php`) — enter passenger and payment details
4. Confirmation (`/confirmation.php`) — purchase receipt (terminal page)

## Test Data
| Field | Value |
|-------|-------|
| Departure city | Boston (`data/book-flight-amex.json`) |
| Destination city | Rome |
| Flight number | 4346 (Lufthansa) |
| Passenger | name, address, city, state, zip code from `data/book-flight-amex.json` |
| Card type | American Express |
| Card number / month / year / name on card | from `data/book-flight-amex.json` (test card) |
| Remember me | true |

## Steps
| # | Action | Expected Result |
|---|--------|------------------|
| 1 | Open the home page | Heading "Welcome to the Simple Travel Agency!" is visible |
| 2 | Select "Boston" as the departure city | Departure dropdown shows "Boston" |
| 3 | Select "Rome" as the destination city | Destination dropdown shows "Rome" |
| 4 | Click "Find Flights" | Reserve page opens with heading "Flights from Boston to Rome:" |
| 5 | Locate flight number 4346 in the results | Exactly one row with flight number 4346 exists |
| 6 | Click "Choose This Flight" on flight 4346 | Purchase page opens with heading "Your flight from … has been reserved." |
| 7 | Enter passenger name, address, city, state and zip code | Each field contains the entered value |
| 8 | Select "American Express" as the card type | Card type dropdown shows "amex" |
| 9 | Enter card number, month, year and name on card | Each field contains the entered value |
| 10 | Check "Remember me" | "Remember me" checkbox is checked |
| 11 | Click "Purchase Flight" | Confirmation page opens with heading "Thank you for your purchase today!" |
| 12 | Review the purchase details | Status is "PendingCapture" and a non-empty purchase Id is shown |

## Overall Expected Result
The user completes the booking with American Express and sees the confirmation page thanking
them for the purchase, with status "PendingCapture" and a purchase Id.

## Postconditions
- A demo purchase is recorded by BlazeDemo (demo environment, no cleanup required)
