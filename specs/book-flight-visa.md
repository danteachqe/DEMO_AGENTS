# Book a Flight with Visa (End-to-End)

**Test ID:** TC-book-flight-visa
**Priority:** High
**Type:** Positive

## What We Are Testing
A guest books a flight from Paris to London end-to-end on BlazeDemo, paying with a Visa card,
and reaches the purchase confirmation page.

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
| Departure city | Paris (`data/book-flight-visa.json`) |
| Destination city | London |
| Flight number | 43 (Virgin America) |
| Passenger | name, address, city, state, zip code from `data/book-flight-visa.json` |
| Card type | Visa |
| Card number / month / year / name on card | from `data/book-flight-visa.json` (test card) |
| Remember me | false |

## Steps
| # | Action | Expected Result |
|---|--------|------------------|
| 1 | Open the home page | Heading "Welcome to the Simple Travel Agency!" is visible |
| 2 | Select "Paris" as the departure city | Departure dropdown shows "Paris" |
| 3 | Select "London" as the destination city | Destination dropdown shows "London" |
| 4 | Click "Find Flights" | Reserve page opens with heading "Flights from Paris to London:" |
| 5 | Locate flight number 43 in the results | Exactly one row with flight number 43 exists |
| 6 | Click "Choose This Flight" on flight 43 | Purchase page opens with heading "Your flight from … has been reserved." |
| 7 | Enter passenger name, address, city, state and zip code | Each field contains the entered value |
| 8 | Select "Visa" as the card type | Card type dropdown shows "visa" |
| 9 | Enter card number, month, year and name on card | Each field contains the entered value |
| 10 | Leave "Remember me" unchecked | "Remember me" checkbox is not checked |
| 11 | Click "Purchase Flight" | Confirmation page opens with heading "Thank you for your purchase today!" |
| 12 | Review the purchase details | Status is "PendingCapture" and a non-empty purchase Id is shown |

## Overall Expected Result
The user completes the booking and sees the confirmation page thanking them for the purchase,
with status "PendingCapture" and a purchase Id.

## Postconditions
- A demo purchase is recorded by BlazeDemo (demo environment, no cleanup required)
