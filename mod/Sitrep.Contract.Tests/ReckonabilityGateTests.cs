using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract.TestSupport;
using Xunit;

[assembly: Sitrep.Contract.SitrepReckonableOn(
    "vessel.resources", "resources.*.current", Sitrep.Contract.ReckoningBases.RateIntegration, "@fake.rates#rate")]
[assembly: Sitrep.Contract.SitrepReckonableOn(
    "vessel.resources", "resources.*.nope", Sitrep.Contract.ReckoningBases.RateIntegration, "@fake.rates#rate")]
[assembly: Sitrep.Contract.SitrepReckonableOn(
    "fake.rates", "rate", Sitrep.Contract.ReckoningBases.RateIntegration, "rate")]

namespace Sitrep.Contract.Tests
{
    /// <summary>
    /// A value marked <c>[SitrepReckonable]</c> promises an API consumer that the
    /// wire carries everything its model needs. These are the facts that keep the
    /// promise honest.
    ///
    /// <para>There is deliberately no baseline and no debt list. A shrink-only
    /// baseline records a legacy population that was already breaching; under
    /// positive declaration the tree starts at zero marks and every mark is added by
    /// someone who chose to add it, so there is nothing to record and adding one
    /// "for symmetry" would only make the first wrong mark cheap to keep.</para>
    /// </summary>
    public class ReckonabilityGateTests
    {
        /// <summary>
        /// Every class in the shipped contract assembly, with no attribute filter:
        /// the universe <c>RtConfig.EmitReckonability</c> sweeps, exactly.
        ///
        /// <para>It was <c>UnitCoverageAssertion.ContractTypes</c>, which keeps only
        /// <c>[SitrepContract]</c> carriers, and codegen has no such filter. One
        /// shipped type sits in that gap: <c>ControlFrame</c> carries
        /// <c>[SitrepTopic("system.frame")]</c> and no <c>[SitrepContract]</c>, so the
        /// narrower sweep was wrong in both directions at once. A mark on it reached
        /// the published artifact with the gate green, and a cross-topic input naming
        /// <c>@system.frame</c> was refused as a topic no <c>[SitrepTopic]</c> type
        /// publishes, which is false. <see cref="TheSweptUniverseCoversEveryTopic"/>
        /// is what stops the two diverging again.</para>
        /// </summary>
        private static IReadOnlyList<Type> ContractTypes() =>
            typeof(VesselTarget).Assembly.GetTypes()
                .Where(t => t.IsClass && !t.IsAbstract)
                .ToList();

        private static IReadOnlyList<Type> FakeTypes() =>
            typeof(ReckonabilityFakes).GetNestedTypes().ToList();

        [Fact]
        public void EveryDeclaredReckonableValueResolvesItsInputs()
        {
            var types = ContractTypes();
            var problems = ReckonabilityAssertion.Problems(
                types,
                ReckonabilityAssertion.TopicPayloads(types),
                ReckonabilityAssertion.KnownBases());

            Assert.True(
                problems.Count == 0,
                "These reckonability declarations name inputs the contract does not publish:\n  "
                    + string.Join("\n  ", problems)
                    + "\n\nA mark is a promise about what the WIRE carries, not about what our client "
                    + "happens to implement: an API consumer holding only the stream has to be able to "
                    + "advance the value from the inputs named. Fix the input spelling, publish the "
                    + "missing input, or drop the mark.");
        }

        /// <summary>
        /// The discovery reaches the contract, so a clean gate means something.
        ///
        /// <para><see cref="EveryDeclaredReckonableValueResolvesItsInputs"/> finds
        /// nothing wrong when every mark resolves and when the sweep narrows to
        /// nothing: <c>[SitrepContract]</c> renamed, the attribute moved, or the
        /// declared-only property filter losing its subject all empty the surface and
        /// report the same zero. Floors plus named spot-checks are what tell those
        /// apart.</para>
        /// </summary>
        [Fact]
        public void DiscoveryReachesTheContractSurface()
        {
            var types = ContractTypes();
            Assert.True(
                types.Count >= 60,
                "Contract type discovery collapsed to " + types.Count
                    + " types, so the reckonability gate is sweeping almost nothing and its clean "
                    + "result says only that it did not look.");

            var payloads = ReckonabilityAssertion.TopicPayloads(types);
            Assert.True(
                payloads.Count >= 30,
                "Topic discovery collapsed to " + payloads.Count
                    + " payloads, so every cross-topic input would fail to resolve, or (worse) a "
                    + "narrowed sweep would find no marks to resolve them for.");

            var marks = ReckonabilityAssertion.Marks(types);
            Assert.True(
                marks.Count >= 8,
                "Only " + marks.Count + " reckonability declarations found. The contract carried seven "
                    + "when the gate landed and eight once AltitudeAsl declared its second model, and a "
                    + "gate over an empty surface reports the same zero problems as a fully declared one.");

            // Grouped, not a dictionary keyed on Where: AltitudeAsl carries two marks
            // and ToDictionary throws on the second. The bases are what is spot-checked,
            // so the value is the SET of them.
            var found = marks
                .GroupBy(m => m.Where, StringComparer.Ordinal)
                .ToDictionary(
                    g => g.Key,
                    g => new HashSet<string>(g.Select(m => m.Declaration.Basis), StringComparer.Ordinal),
                    StringComparer.Ordinal);

            // Spot-checks across both bases and all four marked Topics, so a discovery
            // change that drops a whole family is red here rather than a quiet loss of
            // coverage.
            var expected = new Dictionary<string, string[]>(StringComparer.Ordinal)
            {
                ["VesselTarget.RelativePosition"] = new[] { ReckoningBases.LiveRun },
                ["DockAlignment.RelativePosition"] = new[] { ReckoningBases.LiveRun },
                ["DockAlignment.RelativeVelocity"] = new[] { ReckoningBases.LiveRun },
                ["DockAlignment.Distance"] = new[] { ReckoningBases.LiveRun },
                // A value served by three models: the conic above the atmosphere
                // interface, a rate integration below it, and the live run. Named here
                // as a set so dropping any mark is red.
                ["VesselFlight.AltitudeAsl"] = new[]
                {
                    ReckoningBases.KeplerPropagation,
                    ReckoningBases.RateIntegration,
                    ReckoningBases.LiveRun,
                },
                ["VesselFlight.OrbitalSpeed"] = new[]
                {
                    ReckoningBases.KeplerPropagation,
                    ReckoningBases.LiveRun,
                },
                ["VesselFlight.Latitude"] = new[] { ReckoningBases.LiveRun },
                ["VesselPropulsion.TotalMass"] = new[] { ReckoningBases.LiveRun },
                ["VesselResources.Resources"] = new[] { ReckoningBases.LiveRun },
                ["StageDeltaVEntry.DvVac"] = new[] { ReckoningBases.LiveRun },
                ["StageDeltaVSummary.TotalDvVac"] = new[] { ReckoningBases.LiveRun },
                // A coast moves the phase and a burn moves every element, so the phase carries both.
                ["VesselOrbit.MeanAnomalyAtEpoch"] = new[]
                {
                    ReckoningBases.KeplerPropagation,
                    ReckoningBases.LiveRun,
                },
                // A coast across a change of sphere of influence moves the body and the elements with it, so the elements carry both.
                ["VesselOrbit.Sma"] = new[]
                {
                    ReckoningBases.KeplerPropagation,
                    ReckoningBases.LiveRun,
                },
                ["VesselOrbitTruth.Position"] = new[] { ReckoningBases.LiveRun },
                ["VesselOrbitTruth.Velocity"] = new[] { ReckoningBases.LiveRun },
            };

            foreach (var pair in expected)
            {
                Assert.True(
                    found.TryGetValue(pair.Key, out var bases2),
                    pair.Key + " is no longer declared reckonable. If the mark was removed on purpose, "
                        + "remove it here too and say why in the commit; if it vanished, the sweep has "
                        + "stopped reaching it.");
                Assert.Equal(
                    pair.Value.OrderBy(b => b, StringComparer.Ordinal).ToList(),
                    bases2!.OrderBy(b => b, StringComparer.Ordinal).ToList());
            }
        }

        /// <summary>
        /// The gate looks at every type carrying <c>[SitrepTopic]</c>, which is the
        /// fact that keeps its sweep and codegen's from drifting apart.
        ///
        /// <para>A count floor cannot see this. The narrow sweep was one type short of
        /// 74 and every floor here passed, because a floor answers "did discovery
        /// collapse" and the question is "does it reach the same population the
        /// emitter does". Named against the attribute rather than against
        /// <c>ControlFrame</c>, so the next payload declared without
        /// <c>[SitrepContract]</c> is covered without anyone remembering to add it.</para>
        /// </summary>
        [Fact]
        public void TheSweptUniverseCoversEveryTopic()
        {
            var swept = new HashSet<Type>(ContractTypes());
            var topicTypes = typeof(VesselTarget).Assembly.GetTypes()
                .Where(t => t.IsDefined(typeof(SitrepTopicAttribute), false))
                .ToList();

            Assert.True(
                topicTypes.Count >= 60,
                "Only " + topicTypes.Count + " [SitrepTopic] types found, so this "
                    + "comparison is between two collapsed sets and proves nothing.");

            var missed = topicTypes.Where(t => !swept.Contains(t)).Select(t => t.Name).ToList();
            Assert.True(
                missed.Count == 0,
                "The reckonability gate does not look at these published Topic payloads:\n  "
                    + string.Join("\n  ", missed)
                    + "\n\nRtConfig.EmitReckonability sweeps the whole assembly, so a mark on one "
                    + "of these would be emitted into the published SDK ungated, and a cross-topic "
                    + "input naming its topic would be refused as unpublished.");
        }

        /// <summary>
        /// The marked set is ordered and each value is marked once per model, so the
        /// generated artifact's row order never depends on reflection order.
        ///
        /// <para>The key is <c>(topic, field, basis)</c> rather than
        /// <c>(topic, field)</c>. A value served by two models contributes two rows
        /// legitimately, and on the shorter key those two sort equal, so a
        /// distinctness assertion on it would forbid the second model and an ordering
        /// assertion on it would pass whichever way reflection happened to return
        /// them.</para>
        /// </summary>
        [Fact]
        public void MarkedValuesAreSortedAndFreeOfDuplicates()
        {
            var marks = ReckonabilityAssertion.Marks(ContractTypes()).ToList();

            // The ORDER is asserted on the same three-part key `Marks` sorts by, NOT on the
            // joined string. Joining with "/" puts the separator into the comparison, and it
            // then disagrees with the tuple wherever one topic is a PREFIX of another: "." is
            // 0x2E and "/" is 0x2F, so `vessel.orbit.truth/position` sorts BEFORE
            // `vessel.orbit/epoch` as a string, while the tuple puts the shorter topic
            // `vessel.orbit` first. Both spellings agreed until `vessel.orbit` gained its first
            // mark alongside the pre-existing `vessel.orbit.truth`, and the joined form then
            // failed a correctly sorted list. The real contract now holds that prefix pair, so
            // this assertion is its own regression guard: reverting to the joined key fails here.
            Assert.Equal(
                marks
                    .OrderBy(m => m.Topic, StringComparer.Ordinal)
                    .ThenBy(m => m.Field, StringComparer.Ordinal)
                    .ThenBy(m => m.Declaration.Basis, StringComparer.Ordinal)
                    .Select(JoinedKey)
                    .ToList(),
                marks.Select(JoinedKey).ToList());

            // Distinctness is safe on the joined form: no topic, field or basis contains "/",
            // so a triple is unique exactly when its joined spelling is.
            var keys = marks.Select(JoinedKey).ToList();
            Assert.Equal(keys.Distinct(StringComparer.Ordinal).Count(), keys.Count);
        }

        /// <summary>
        /// The joined key is for reading a failure, never for ordering one. Pinned because the
        /// two spellings agree on almost every pair, so a future simplification back to
        /// <c>OrderBy(joined)</c> would look harmless and pass until the next prefix pair.
        /// </summary>
        [Fact]
        public void JoiningTheKeyReordersAPrefixPair()
        {
            var tupleOrder = new[] { ("vessel.orbit", "epoch"), ("vessel.orbit.truth", "position") };
            var joined = tupleOrder.Select(t => t.Item1 + "/" + t.Item2).ToList();

            Assert.Equal(
                tupleOrder.OrderBy(t => t.Item1, StringComparer.Ordinal).ToList(),
                tupleOrder.ToList());
            Assert.NotEqual(joined.OrderBy(k => k, StringComparer.Ordinal).ToList(), joined);
        }

        private static string JoinedKey(ReckonabilityAssertion.ReckonableMark m) =>
            m.Topic + "/" + m.Field + "/" + m.Declaration.Basis;

        /// <summary>
        /// The gate can see both answers, on planted fixtures.
        ///
        /// <para>The clean arm is not optional. A detector stuck on "clean" reports a
        /// green tree it never looked at; a detector stuck on "broken" reports the
        /// whole tree as debt forever, and neither failure is visible from the other
        /// side. Each planted arm also asserts the offending token appears in the
        /// message, because a count that moved says the gate fired, not that it fired
        /// for the right reason.</para>
        /// </summary>
        [Fact]
        public void TheGateCanSeeBothAnswers()
        {
            var fakes = FakeTypes();
            Assert.True(
                fakes.Count >= 12,
                "The planted fixtures are gone or unreachable (" + fakes.Count + " found). With no "
                    + "fixture to fail on, this test proves nothing about the gate.");

            var payloads = ReckonabilityAssertion.TopicPayloads(fakes);
            var bases = ReckonabilityAssertion.KnownBases();
            Assert.Contains(ReckoningBases.KeplerPropagation, bases);

            Assert.Empty(ProblemsFor(typeof(ReckonabilityFakes.Resolvable), payloads, bases));
            // The second clean arm, and it is the one that matters for this shape: two
            // marks on one property, each with its own basis and its own resolvable
            // inputs, is what AltitudeAsl ships. A gate that reported a problem here
            // would make a second model undeclarable.
            Assert.Empty(ProblemsFor(typeof(ReckonabilityFakes.TwoModels), payloads, bases));
            Assert.Empty(ProblemsFor(typeof(ReckonabilityFakes.DerivedUnderTheSameModel), payloads, bases));

            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.DanglingSameTopicInput), "noSuchField", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.DanglingCrossTopicInput), "no.such.topic", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.DanglingCrossTopicField), "noSuchField", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.SelfReferentialInput), "implicit", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.ArrayTopicMark), "[SitrepEntryKey]", payloads, bases);
            Assert.Empty(ProblemsFor(typeof(ReckonabilityFakes.KeyedArrayTopicMark), payloads, bases));
            Assert.Empty(ProblemsFor(typeof(ReckonabilityFakes.NestedKeyedLists), payloads, bases));
            Assert.Empty(ProblemsFor(typeof(ReckonabilityFakes.DictionaryCrossed), payloads, bases));
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.NestedUnkeyedList), "[SitrepEntryKey]", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.TwoKeys), "2 entry keys", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.UntopickedMark), "no [SitrepTopic]", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.TopicWithoutContractAttribute), "noSuchField", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.UnknownBasis), "vibes", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.NoInputs), "no declared inputs", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.DuplicateInput), "declared 2 times", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.DerivedUnderAnotherModel), "not by rate-integration", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.CombinationDeclared), "the SDK's own", payloads, bases);
            AssertOneProblemMentioning(
                typeof(ReckonabilityFakes.DuplicateBasis), "the same basis is declared 2 times",
                payloads, bases);
        }

        /// <summary>
        /// A mark nested two lists deep is found where the wire puts it, under the
        /// path a client reads, with every list it crosses.
        /// </summary>
        [Fact]
        public void ANestedMarkIsFoundAtItsWirePath()
        {
            var mark = Assert.Single(ReckonabilityAssertion.Marks(new[] { typeof(ReckonabilityFakes.NestedKeyedLists) }));
            Assert.Equal("fake.nested-keyed", mark.Topic);
            Assert.Equal("*.rules.*.level", mark.Field);
            Assert.Equal(
                new[] { typeof(ReckonabilityFakes.NestedKeyedLists), typeof(ReckonabilityFakes.KeyedRule) },
                mark.Lists);
        }

        /// <summary>
        /// A mark on a Topic payload's own property speaks for that Topic only. The
        /// craft's orbit is carried forward by its own engines; the same shape
        /// published as a target's orbit is another craft under other forces.
        /// </summary>
        [Fact]
        public void ATopicsOwnMarkDoesNotFollowItsShapeIntoAnotherTopic()
        {
            var marks = ReckonabilityAssertion.Marks(ContractTypes());
            Assert.Contains(marks, m => m.Topic == "vessel.orbit" && m.Field == "sma");
            Assert.DoesNotContain(marks, m => m.Topic == "vessel.target" && m.Field.StartsWith("orbit.", StringComparison.Ordinal));
        }

        /// <summary>
        /// An assembly-level mark on another owner's Topic is held to the same
        /// rules as a property mark. The three planted on this test assembly are a
        /// clean one, a path the payload does not publish, and one naming a Topic
        /// this assembly owns.
        /// </summary>
        [Fact]
        public void AnAssemblyMarkOnAnotherOwnersTopicIsGated()
        {
            var payloads = new Dictionary<string, Type>(
                (Dictionary<string, Type>)ReckonabilityAssertion.TopicPayloads(ContractTypes()), StringComparer.Ordinal);
            foreach (var pair in ReckonabilityAssertion.TopicPayloads(FakeTypes()))
            {
                payloads[pair.Key] = pair.Value;
            }

            var problems = ReckonabilityAssertion.ProblemsOn(
                typeof(ReckonabilityGateTests).Assembly, payloads, ReckonabilityAssertion.KnownBases());

            Assert.Equal(2, problems.Count);
            Assert.Contains(problems, p => p.Contains("resources.*.nope", StringComparison.Ordinal)
                && p.Contains("'nope' is not a published property", StringComparison.Ordinal));
            Assert.Contains(problems, p => p.StartsWith("fake.rates", StringComparison.Ordinal)
                && p.Contains("this contract's own Topic", StringComparison.Ordinal));
            Assert.DoesNotContain(problems, p => p.Contains("resources.*.current", StringComparison.Ordinal));
        }

        private static IReadOnlyList<string> ProblemsFor(
            Type fixture,
            IReadOnlyDictionary<string, Type> payloads,
            IReadOnlyCollection<string> bases) =>
            ReckonabilityAssertion.Problems(new[] { fixture }, payloads, bases);

        private static void AssertOneProblemMentioning(
            Type fixture,
            string token,
            IReadOnlyDictionary<string, Type> payloads,
            IReadOnlyCollection<string> bases)
        {
            var problems = ProblemsFor(fixture, payloads, bases);

            Assert.True(
                problems.Count == 1,
                fixture.Name + " should produce exactly one problem, produced " + problems.Count
                    + ": " + string.Join(" | ", problems));
            Assert.Contains(token, problems[0], StringComparison.Ordinal);
        }
    }
}
