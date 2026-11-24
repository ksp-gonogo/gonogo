using System;
using Sitrep.Contract;
using Sitrep.Propagation.Contacts;
using Xunit;

namespace Sitrep.Propagation.Tests.Contacts
{
    /// <summary>A link model that cannot always say: those stretches are neither contact nor no contact.</summary>
    public class ContactPlannerNotKnownTests
    {
        /* A link that always holds where it knows, and does not know between UT 1,000 and 2,000. */
        private sealed class BlindBetween : IContactLinkModel, IContactLinkKnowledge
        {
            public double MarginAt(double ut, Vector3d from, Vector3d to, IContactPositions positions) => 1.0;

            public bool KnownAt(double ut, Vector3d from, Vector3d to, IContactPositions positions) => ut < 1000.0 || ut > 2000.0;
        }

        private sealed class Throws : IContactLinkModel, IContactLinkKnowledge
        {
            public double MarginAt(double ut, Vector3d from, Vector3d to, IContactPositions positions) => throw new InvalidOperationException("broken");

            public bool KnownAt(double ut, Vector3d from, Vector3d to, IContactPositions positions) => true;
        }

        private static ContactPlan Plan(IContactLinkModel link)
        {
            var nodes = new[]
            {
                ContactPlannerTests.Craft("vessel:a", ContactPlannerTests.KerbinOrbit(700_000.0, 0.0)),
                ContactPlannerTests.Craft("vessel:b", ContactPlannerTests.KerbinOrbit(700_000.0, 0.5)),
            };
            var pairs = new[] { new PlanPair("vessel:a", "vessel:b", ContactPlannerTests.KerbinOnly(), null, link) };
            return ContactPlanner.Plan(nodes, pairs, ContactPlannerTests.Propagator(), ContactPlannerTests.Kerbin, 0.0, 3600.0, 10.0, 0.05);
        }

        [Fact]
        public void A_stretch_the_model_cannot_say_is_reported_not_known_and_no_window_covers_it()
        {
            var pair = Plan(new BlindBetween()).Pairs[0];

            var span = Assert.Single(pair.NotKnown);
            Assert.InRange(span.OpenUt!.Value, 999.9, 1000.1);
            Assert.InRange(span.CloseUt!.Value, 1999.9, 2000.1);
            Assert.Equal(2, pair.Windows.Count);
            Assert.Null(pair.Windows[0].OpenUt);
            Assert.InRange(pair.Windows[0].CloseUt!.Value, 999.9, 1000.1);
            Assert.InRange(pair.Windows[1].OpenUt!.Value, 1999.9, 2000.1);
        }

        [Fact]
        public void A_model_that_knows_throughout_reports_nothing_not_known()
        {
            Assert.Empty(Plan(new ContactPlannerTestsAlwaysKnown()).Pairs[0].NotKnown);
        }

        [Fact]
        public void A_model_that_throws_is_a_defect_reported_once_and_its_pair_is_planned_on_range_alone()
        {
            var plan = Plan(new Throws());

            var defect = Assert.Single(plan.Defects);
            Assert.Contains("vessel:a to vessel:b", defect);
            Assert.Contains("broken", defect);
            Assert.Empty(plan.Pairs[0].NotKnown);
            Assert.Single(plan.Pairs[0].Windows);
        }

        private sealed class ContactPlannerTestsAlwaysKnown : IContactLinkModel, IContactLinkKnowledge
        {
            public double MarginAt(double ut, Vector3d from, Vector3d to, IContactPositions positions) => 1.0;

            public bool KnownAt(double ut, Vector3d from, Vector3d to, IContactPositions positions) => true;
        }
    }
}
