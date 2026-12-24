package com.digitalsolutions.diagnosticlab.domain.util

import com.digitalsolutions.diagnosticlab.domain.model.Booking
import com.digitalsolutions.diagnosticlab.domain.model.BookingStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate

class ActiveBookingTest {

    private val today = LocalDate.of(2026, 12, 8)

    private fun booking(id: String, status: BookingStatus, date: LocalDate) = Booking(
        id = id, patientId = "p1", patientName = "Test", laboratoryId = "LAB-6", laboratoryName = "Lab",
        addressLabel = "Home", addressLine = "12 Street", addressLatitude = null, addressLongitude = null,
        scheduledDate = date, scheduledTimeSlot = "09:00-10:00", status = status, items = emptyList(),
        totalAmount = 800.0, phlebotomistId = null, createdAtMillis = 0L
    )

    @Test
    fun `in progress booking is shown`() {
        val b = booking("B1", BookingStatus.PROCESSING, today.minusDays(10))
        assertEquals("B1", pickActiveBooking(listOf(b), today)?.id)
    }

    @Test
    fun `report ready booking is shown for a few days`() {
        val b = booking("B2", BookingStatus.REPORT_READY, today.minusDays(REPORT_READY_HOME_DAYS))
        assertEquals("B2", pickActiveBooking(listOf(b), today)?.id)
    }

    @Test
    fun `old report ready booking drops off the home card`() {
        val b = booking("B3", BookingStatus.REPORT_READY, today.minusDays(REPORT_READY_HOME_DAYS + 1))
        assertNull(pickActiveBooking(listOf(b), today))
    }

    @Test
    fun `finished and cancelled bookings are never shown`() {
        val list = listOf(
            booking("B4", BookingStatus.REPORT_DELIVERED, today),
            booking("B5", BookingStatus.CANCELLED_BY_PATIENT, today),
            booking("B6", BookingStatus.CANCELLED_BY_LAB, today),
            booking("B7", BookingStatus.PENDING_PAYMENT, today)
        )
        assertNull(pickActiveBooking(list, today))
    }

    @Test
    fun `first qualifying booking wins`() {
        val list = listOf(
            booking("old", BookingStatus.REPORT_READY, today.minusDays(30)),
            booking("live", BookingStatus.CONFIRMED, today)
        )
        assertEquals("live", pickActiveBooking(list, today)?.id)
    }
}
