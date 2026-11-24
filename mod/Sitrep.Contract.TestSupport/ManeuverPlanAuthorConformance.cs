using Xunit;

namespace Sitrep.Contract.TestSupport
{
    /// <summary>
    /// What <see cref="IManeuverPlanAuthor"/> promises, for an implementer to run
    /// against their own backend: a burn added to the craft's plan can be changed and
    /// removed by the id it was given, and an id it was not given is refused.
    /// </summary>
    public static class ManeuverPlanAuthorConformance
    {
        /// <summary>
        /// Asserts the round trip of one burn: adding it gives an id, changing it by
        /// that id succeeds, removing it by that id succeeds, and then changing or
        /// removing the same id is refused with a reason rather than thrown at. An id
        /// that was never given is refused the same way.
        /// </summary>
        /// <param name="author">The backend under test.</param>
        /// <param name="ut">The instant a burn is added at, which the craft's plan can take a burn at.</param>
        public static void AssertManeuverPlanAuthorContract(IManeuverPlanAuthor author, double ut)
        {
            Assert.NotNull(author);
            var name = author.GetType().Name;

            var added = author.AddBurn(ut, 10.0, 0.0, 0.0);
            Assert.True(
                added.Success && !string.IsNullOrWhiteSpace(added.Payload),
                name + ".AddBurn did not accept a burn it was asked to add, or gave it no id. The id is how the "
                + "plan's step finds its burn again.");
            var id = added.Payload!;

            var changed = author.UpdateBurn(id, ut, 12.0, 1.0, -1.0);
            Assert.True(changed.Success, name + ".UpdateBurn refused the id AddBurn had just given.");

            var removed = author.RemoveBurn(id);
            Assert.True(removed.Success, name + ".RemoveBurn refused the id AddBurn had given.");

            AssertRefused(name + ".UpdateBurn of a removed burn", author.UpdateBurn(id, ut, 1.0, 0.0, 0.0));
            AssertRefused(name + ".RemoveBurn of a removed burn", author.RemoveBurn(id));
            AssertRefused(name + ".UpdateBurn of an id never given", author.UpdateBurn("no-such-burn", ut, 1.0, 0.0, 0.0));
            AssertRefused(name + ".RemoveBurn of an id never given", author.RemoveBurn("no-such-burn"));
        }

        private static void AssertRefused(string what, CommandResult result)
        {
            Assert.NotNull(result);
            Assert.True(
                !result.Success && result.ErrorCode != null,
                what + " was not refused with a code. A burn the plan does not hold is refused, never ignored.");
        }
    }
}
