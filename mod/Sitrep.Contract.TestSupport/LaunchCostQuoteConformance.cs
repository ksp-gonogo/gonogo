using System;
using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="ILaunchCostQuote"/> promises, for an implementer to run
    /// against their own launch handler.
    /// </summary>
    public static class LaunchCostQuoteConformance
    {
        /// <summary>
        /// Asserts the contract for one craft: the quote does not throw, is
        /// absent or a finite figure of zero or more, and reads the same when
        /// asked again, since it is asked at every capture of the saved craft
        /// list and must only read.
        /// </summary>
        /// <param name="quote">The handler's quote, set up with the game state the craft is asked about in.</param>
        /// <param name="shipName">The craft, as a launch names it.</param>
        /// <param name="facility">The facility it was designed in: <c>"VAB"</c> or <c>"SPH"</c>.</param>
        /// <returns>The figure, so a caller can assert the value its own scenario expects.</returns>
        public static double? AssertQuoteContract(ILaunchCostQuote quote, string shipName, string facility)
        {
            Assert.NotNull(quote);
            var name = quote.GetType().Name;

            double? first;
            try
            {
                first = quote.LaunchCost(shipName, facility);
            }
            catch (Exception ex)
            {
                Assert.Fail(
                    name + ": a quote for \"" + shipName + "\" threw " + ex.GetType().Name
                    + " (" + ex.Message + "); it returns null for a launch it would not perform.");
                return null;
            }

            if (first is double value)
            {
                Assert.True(
                    !double.IsNaN(value) && !double.IsInfinity(value) && value >= 0,
                    name + ": a quote is null or a finite figure of zero or more, not " + value + ".");
            }

            var second = quote.LaunchCost(shipName, facility);
            Assert.True(
                Equals(first, second),
                name + ": asked twice about \"" + shipName + "\" with nothing changed, it answered "
                + (first?.ToString() ?? "null") + " then " + (second?.ToString() ?? "null") + ".");

            return first;
        }
    }
}
