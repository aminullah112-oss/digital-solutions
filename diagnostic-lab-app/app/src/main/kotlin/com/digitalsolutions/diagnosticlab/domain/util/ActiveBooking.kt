package com.digitalsolutions.diagnosticlab.domain.util

import com.digitalsolutions.diagnosticlab.domain.model.Booking
import com.digitalsolutions.diagnosticlab.domain.model.BookingStatus
import java.time.LocalDate

/** Statuses where the visit or the lab work is still going on. */
private val IN_PROGRESS = setOf(
    BookingStatus.CONFIRMED, BookingStatus.PHLEBOTOMIST_ASSIGNED, BookingStatus.PHLEBOTOMIST_ON_THE_WAY,
    BookingStatus.ARRIVED, BookingStatus.SAMPLE_COLLECTED, BookingStatus.SAMPLE_IN_TRANSIT,
    BookingStatus.RECEIVED_AT_LAB, BookingStatus.PROCESSING
)

/** How long a booking with a ready report stays on the home card before it drops into history. */
const val REPORT_READY_HOME_DAYS = 3L

/**
 * The booking to show in the home card, or null. In-progress bookings always qualify. A booking whose
 * report is ready qualifies only for a few days after its visit date, so an old finished booking does
 * not sit on the home screen for ever (the report stays under Reports and the booking under Bookings).
 */
fun pickActiveBooking(bookings: List<Booking>, today: LocalDate): Booking? =
    bookings.firstOrNull { b ->
        b.status in IN_PROGRESS ||
            (b.status == BookingStatus.REPORT_READY && !b.scheduledDate.isBefore(today.minusDays(REPORT_READY_HOME_DAYS)))
    }
