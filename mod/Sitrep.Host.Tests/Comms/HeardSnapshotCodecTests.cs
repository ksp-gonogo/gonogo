using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Sitrep.Propagation.Visibility;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    public class HeardSnapshotCodecTests
    {
        private static readonly OrbitElements Orbit = new OrbitElements(700_000.0, 0.01, 0.2, 0.3, 0.4, 0.5, 60.0, 3.5316e12);

        private static HeardSnapshot RoundTrip(params CraftState[] states) =>
            HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(new HeardSnapshot(new[]
            {
                new HeardAtCentre("ground:ksc", states, new Dictionary<string, bool> { ["vessel:a"] = false }),
            })))!;

        private sealed class FakeStrength : IPersistableLinkStrength
        {
            private readonly double _bits;

            public FakeStrength(double bits) => _bits = bits;

            public string ModelId => "fake.v1";

            public Dictionary<string, object?> Describe() => new Dictionary<string, object?> { ["bits"] = _bits };

            public ContactHopFacts FactsAt(double ut, double separationMeters) =>
                new ContactHopFacts(0.5, SignalQuantity.RangeFraction, new Dictionary<string, object?> { ["fake"] = new Dictionary<string, object?> { ["bits"] = _bits, ["metres"] = separationMeters } });
        }

        private static IContactLinkStrength? RestoreFake(string model, IReadOnlyDictionary<string, object?> data) =>
            model == "fake.v1" && data.TryGetValue("bits", out var bits) && bits is double d ? new FakeStrength(d) : null;

        [Fact]
        public void AStrengthModelACraftWasHeardWithComesBackAndAnswersAsItDid()
        {
            var links = new Dictionary<string, CraftLink> { ["ground:ksc"] = new CraftLink(2.5e9, null, new FakeStrength(6.0)), ["vessel:b"] = new CraftLink(null, null) };
            var heard = CraftState.Orbiting("vessel:a", 120.0, 1, Orbit, null, 9000.0, true, links);
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[] { new HeardAtCentre("ground:ksc", new[] { heard }, new Dictionary<string, bool>()) }));

            var state = HeardSnapshotCodec.Decode(encoded, RestoreFake)!.Centres.Single().States.Single();

            var facts = state.Links["ground:ksc"].Strength!.FactsAt(0.0, 11.0);
            var fake = Assert.IsType<Dictionary<string, object?>>(facts.Extensions!["fake"]);
            Assert.Equal(6.0, fake["bits"]);
            Assert.Equal(11.0, fake["metres"]);
            Assert.Null(state.Links["vessel:b"].Strength);
        }

        /// <summary>Which centres can hear each craft, as each centre last heard it, survives a save, so a centre's contact is what it was before the load.</summary>
        [Fact]
        public void HowAGoneCraftEndedItsLastEntryAndItsDismissalComeBack()
        {
            var listed = new Dictionary<string, object?> { ["vesselId"] = "a", ["name"] = "Probe", ["vesselType"] = 3 };
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[]
            {
                new HeardAtCentre(
                    "ground:ksc",
                    new[] { CraftState.Gone("vessel:a", 300.0, CraftEnd.Destroyed, listed) },
                    new Dictionary<string, bool>(),
                    sightings: new[] { CraftSighting.Gone("vessel:b", 310.0, CraftEnd.Recovered, listed) },
                    dismissed: new[] { "vessel:a" }),
            }));

            var back = HeardSnapshotCodec.Decode(encoded)!.Centres.Single();

            var state = Assert.Single(back.States);
            Assert.Equal(CraftEnd.Destroyed, state.End);
            Assert.Equal("Probe", state.Roster!["name"]);
            var sighting = Assert.Single(back.Sightings);
            Assert.Equal(CraftEnd.Recovered, sighting.End);
            Assert.Equal("Probe", sighting.Listed!["name"]);
            Assert.Equal(new[] { "vessel:a" }, back.Dismissed);
        }

        /// <summary>A save that does not say how a craft ended is one that never learned, and so lists none.</summary>
        [Fact]
        public void AGoneCraftSavedWithNoEndReadsAsLeavingWithNoWordOfHow()
        {
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[]
            {
                new HeardAtCentre("ground:ksc", new[] { CraftState.Gone("vessel:a", 300.0) }, new Dictionary<string, bool>()),
            }));

            Assert.Equal(CraftEnd.Absorbed, HeardSnapshotCodec.Decode(encoded)!.Centres.Single().States.Single().End);
        }

        [Fact]
        public void WhoCanHearEachCraftComesBackAsTheCentreLastHeardIt()
        {
            var reach = new CraftReach("vessel:a", 300.0, new Dictionary<string, double> { ["ground:ksc"] = 300.0, ["ground:far"] = 120.0 });
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[]
            {
                new HeardAtCentre("ground:ksc", new CraftState[0], new Dictionary<string, bool>(), reaches: new[] { reach }),
            }));

            var back = Assert.Single(HeardSnapshotCodec.Decode(encoded)!.Centres.Single().Reaches);

            Assert.Equal("vessel:a", back.Id);
            Assert.Equal(300.0, back.CapturedUt);
            Assert.True(back.Reaches("ground:ksc"));
            Assert.False(back.Reaches("ground:far"));
            Assert.Equal(120.0, back.LastReachedAt("ground:far"));
        }

        [Fact]
        public void ACrewedCentresReportComesBackAsTheCentreLastHadIt()
        {
            var report = new CentreReport("vessel:crewed", 480.0, new Dictionary<string, CentreContact>
            {
                ["vessel:a"] = new CentreContact(CentreContactState.Silent, 470.0),
                ["vessel:b"] = new CentreContact(CentreContactState.InContact, 480.0),
            });
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[]
            {
                new HeardAtCentre("ground:ksc", new CraftState[0], new Dictionary<string, bool>(), reports: new[] { report }),
            }));

            var back = Assert.Single(HeardSnapshotCodec.Decode(encoded)!.Centres.Single().Reports);

            Assert.Equal("vessel:crewed", back.Centre);
            Assert.Equal(480.0, back.CapturedUt);
            Assert.Equal(CentreContactState.Silent, back.Contacts["vessel:a"].State);
            Assert.Equal(470.0, back.Contacts["vessel:a"].LastContactUt);
            Assert.Equal(CentreContactState.InContact, back.Contacts["vessel:b"].State);
        }

        /// <summary>Home's judgements come back from what home itself heard of them, which is how a declaration and its number survive a load.</summary>
        [Fact]
        public void ForecastsAndHomeJudgementsComeBackAsTheCentreLastHadThem()
        {
            var forecast = new CraftForecast("vessel:a", 1000.0, 1000.0, 4000.0, SilenceDeadlineBasis.PolicyCeiling, 3500.0, 120.0);
            var cleared = new CraftForecast("vessel:b", 900.0, null, null, null, null, null);
            var verdict = new HomeVerdict { Id = "vessel:a", State = HomeVerdictState.Nominal, DeclaredLostUt = 4601.0, LostSeq = 2, WithdrawnUt = 6000.0 };
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[]
            {
                new HeardAtCentre("ground:ksc", new CraftState[0], new Dictionary<string, bool>(), forecasts: new[] { forecast, cleared }, verdicts: new[] { verdict }),
            }));

            var back = HeardSnapshotCodec.Decode(encoded)!.Centres.Single();

            var a = back.Forecasts.Single(f => f.Id == "vessel:a");
            Assert.Equal(1000.0, a.OnsetUt);
            Assert.Equal(4000.0, a.DeadlineUt);
            Assert.Equal(SilenceDeadlineBasis.PolicyCeiling, a.Basis);
            Assert.Equal(3500.0, a.PredictedReacquisitionUt);
            Assert.Equal(120.0, a.PredictionGraceSec);
            Assert.Null(back.Forecasts.Single(f => f.Id == "vessel:b").DeadlineUt);
            var judged = Assert.Single(back.Verdicts);
            Assert.Equal(HomeVerdictState.Nominal, judged.State);
            Assert.Equal(4601.0, judged.DeclaredLostUt);
            Assert.Equal(2, judged.LostSeq);
            Assert.Equal(6000.0, judged.WithdrawnUt);
        }

        private sealed class FakeRestorer : ILinkStrengthRestorer
        {
            public IContactLinkStrength? RestoreLinkStrength(string modelId, IReadOnlyDictionary<string, object?> data) => RestoreFake(modelId, data);
        }

        [Fact]
        public void TheFakeBackendMeetsTheRestorerConformanceAssertion()
        {
            Sitrep.Contract.TestSupport.LinkStrengthPersistenceConformance.AssertRestorerContract(
                new FakeRestorer(), new FakeStrength(6.0), described => described, new[] { 10.0, 1e6, 1e9 });
        }

        private sealed class BulkyStrength : IPersistableLinkStrength
        {
            private readonly string _craft;

            public BulkyStrength(string craft) => _craft = craft;

            public string ModelId => "bulky.v1";

            public Dictionary<string, object?> Describe()
            {
                var antennas = new List<object?>();
                for (var i = 0; i < 6; i++)
                {
                    antennas.Add(new Dictionary<string, object?> { ["id"] = _craft + "/" + i, ["txPowerDbm"] = 40.0 + i, ["band"] = "S", ["note"] = new string('x', 120) });
                }
                return new Dictionary<string, object?> { ["from"] = antennas, ["to"] = antennas, ["label"] = _craft };
            }

            public ContactHopFacts FactsAt(double ut, double separationMeters) => new ContactHopFacts(0.5, SignalQuantity.RangeFraction);
        }

        private static int EncodedSize(int craft, int centres, bool strengths)
        {
            var heardAt = new List<HeardAtCentre>();
            for (var c = 0; c < centres; c++)
            {
                var states = new List<CraftState>();
                for (var a = 0; a < craft; a++)
                {
                    var links = new Dictionary<string, CraftLink>();
                    for (var b = 0; b < craft; b++)
                    {
                        if (a != b)
                        {
                            links["vessel:" + b] = new CraftLink(1e9, null, strengths ? new BulkyStrength("vessel:" + a) : null);
                        }
                    }
                    states.Add(CraftState.Orbiting("vessel:" + a, 100.0, 1, Orbit, null, 9000.0, true, links));
                }
                heardAt.Add(new HeardAtCentre("ground:" + c, states, new Dictionary<string, bool>()));
            }
            return HeardSnapshotCodec.Encode(new HeardSnapshot(heardAt)).Length;
        }

        [Fact]
        public void TheStrengthModelsAddToASaveByTheCraftAndNotByTheCraftTimesTheCentresTimesTheLinks()
        {
            const int craft = 6;
            const int centres = 16;
            var described = System.Text.Encoding.UTF8.GetByteCount(
                System.Text.Json.JsonSerializer.Serialize(new BulkyStrength("vessel:0").Describe())) * 4 / 3;

            var added = EncodedSize(craft, centres, true) - EncodedSize(craft, centres, false);

            var written = (double)craft * (craft - 1) * centres * described;
            Assert.True(added < written * 0.1, "the models add " + added + " bytes where writing each in full would add " + (long)written);
            var more = EncodedSize(craft, centres * 2, true) - EncodedSize(craft, centres * 2, false);
            Assert.True(more < added * 2.5, "doubling the centres more than doubled what the models add: " + added + " to " + more);
        }

        private sealed class FakeLink : IPersistableContactLinkModel
        {
            private readonly double _reach;

            public FakeLink(double reach) => _reach = reach;

            public string ModelId => "fakeLink.v1";

            public Dictionary<string, object?> Describe() => new Dictionary<string, object?> { ["reach"] = _reach };

            public double MarginAt(double ut, Vector3d from, Vector3d to, IContactPositions positions) => _reach - (to - from).Magnitude();
        }

        private static IContactLinkModel? RestoreFakeLink(string model, IReadOnlyDictionary<string, object?> data) =>
            model == "fakeLink.v1" && data.TryGetValue("reach", out var reach) && reach is double d ? new FakeLink(d) : null;

        /// <summary>
        /// A craft a centre cannot hear keeps the state it was last heard with, so
        /// the link model in that state is the only thing that plans the pair on
        /// the backend's own terms rather than on range alone.
        /// </summary>
        [Fact]
        public void ALinkModelACraftWasHeardWithComesBackAndAnswersAsItDid()
        {
            var links = new Dictionary<string, CraftLink> { ["vessel:b"] = new CraftLink(9e11, new FakeLink(5.0)), ["ground:ksc"] = new CraftLink(2.5e9, null) };
            var heard = CraftState.Orbiting("vessel:a", 120.0, 1, Orbit, null, 9000.0, true, links);
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[] { new HeardAtCentre("ground:ksc", new[] { heard }, new Dictionary<string, bool>()) }));

            var state = HeardSnapshotCodec.Decode(encoded, null, RestoreFakeLink)!.Centres.Single().States.Single();

            var link = state.Links["vessel:b"].Link!;
            Assert.Equal(2.0, link.MarginAt(0.0, new Vector3d(0, 0, 0), new Vector3d(3, 0, 0), null!), 9);
            Assert.Equal(9e11, state.Links["vessel:b"].MaxRangeMeters);
            Assert.Null(state.Links["ground:ksc"].Link);
        }

        private sealed class FakeLinkRestorer : ILinkModelRestorer
        {
            public IContactLinkModel? RestoreLinkModel(string modelId, IReadOnlyDictionary<string, object?> data) => RestoreFakeLink(modelId, data);
        }

        [Fact]
        public void TheFakeLinkRestorerKeepsTheRestorerContract()
        {
            Sitrep.Contract.TestSupport.LinkModelPersistenceConformance.AssertRestorerContract(
                new FakeLinkRestorer(),
                new FakeLink(5.0),
                described => described,
                null!,
                new[] { (new Vector3d(0, 0, 0), new Vector3d(1, 0, 0)), (new Vector3d(0, 0, 0), new Vector3d(9, 0, 0)) });
        }

        [Fact]
        public void ALinkModelNoBackendCanBuildAgainLeavesThePairOnRangeAlone()
        {
            var links = new Dictionary<string, CraftLink> { ["vessel:b"] = new CraftLink(9e11, new FakeLink(5.0)) };
            var heard = CraftState.Orbiting("vessel:a", 120.0, 1, Orbit, null, 9000.0, true, links);
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[] { new HeardAtCentre("ground:ksc", new[] { heard }, new Dictionary<string, bool>()) }));

            Assert.Null(HeardSnapshotCodec.Decode(encoded)!.Centres.Single().States.Single().Links["vessel:b"].Link);
            Assert.Null(HeardSnapshotCodec.Decode(encoded, null, (model, data) => throw new System.InvalidOperationException("unreadable"))!.Centres.Single().States.Single().Links["vessel:b"].Link);
        }

        [Fact]
        public void AStrengthModelNoBackendCanBuildAgainLeavesThePairWithoutOne()
        {
            var links = new Dictionary<string, CraftLink> { ["ground:ksc"] = new CraftLink(2.5e9, null, new FakeStrength(6.0)) };
            var heard = CraftState.Orbiting("vessel:a", 120.0, 1, Orbit, null, 9000.0, true, links);
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[] { new HeardAtCentre("ground:ksc", new[] { heard }, new Dictionary<string, bool>()) }));

            Assert.Null(HeardSnapshotCodec.Decode(encoded)!.Centres.Single().States.Single().Links["ground:ksc"].Strength);
            Assert.Null(HeardSnapshotCodec.Decode(encoded, (model, data) => throw new System.InvalidOperationException("unreadable"))!.Centres.Single().States.Single().Links["ground:ksc"].Strength);
        }

        [Fact]
        public void AnOrbitingCraftComesBackAsItWasHeardWithItsListingAndItsRangesAndNoLinkModel()
        {
            var links = new Dictionary<string, CraftLink> { ["ground:ksc"] = new CraftLink(2.5e9, null), ["vessel:b"] = new CraftLink(null, null) };
            var listed = new Dictionary<string, object?> { ["vesselId"] = "a", ["name"] = "Alpha", ["vesselType"] = (int)VesselType.Probe, ["crewCount"] = 2, ["commsConnected"] = true };
            var secular = new SecularOrbit(Orbit, 1e-7, 2e-7, 1e-3, 5000.0, SecularBasis.J2Estimate);
            var heard = CraftState.Orbiting("vessel:a", 120.0, 1, Orbit, secular, 9000.0, true, links, settled: false).Named("Alpha").Listed(listed);

            var back = RoundTrip(heard).Centres.Single();

            Assert.Equal("ground:ksc", back.Centre);
            Assert.False(back.Links["vessel:a"]);
            var state = back.States.Single();
            Assert.Equal("vessel:a", state.Id);
            Assert.Equal(120.0, state.CapturedUt);
            Assert.True(state.Exists);
            Assert.True(state.Plannable);
            Assert.False(state.Settled);
            Assert.Equal(1, state.BodyIndex);
            Assert.Equal(Orbit.Sma, state.Orbit!.Value.Sma);
            Assert.Equal(Orbit.Mu, state.Orbit.Value.Mu);
            Assert.Equal(Orbit.Epoch, state.Orbit.Value.Epoch);
            Assert.Equal(9000.0, state.ValidUntilUt);
            Assert.Equal(1e-3, state.Secular!.Value.MeanAnomalyRate);
            Assert.Equal(SecularBasis.J2Estimate, state.Secular.Value.Basis);
            Assert.Equal(5000.0, state.Secular.Value.ValidUntilUt);
            Assert.Equal("Alpha", state.Name);
            Assert.Equal(2, state.Roster!["crewCount"]);
            Assert.Equal((int)VesselType.Probe, state.Roster["vesselType"]);
            Assert.Equal(true, state.Roster["commsConnected"]);
            Assert.Equal(2.5e9, state.Links["ground:ksc"].MaxRangeMeters);
            Assert.Null(state.Links["vessel:b"].MaxRangeMeters);
            Assert.All(state.Links.Values, link => Assert.Null(link.Link));
            Assert.NotNull(state.ToPlanNode());
        }

        [Fact]
        public void ACraftHeardToBeACommandCentreComesBackAsOne()
        {
            var entry = new CommandCentreEntry
            {
                Id = "vessel:a", DisplayName = "Alpha", Kind = "CrewedVessel", BodyIndex = 2, Active = true, IsHome = true, IsHomeFallback = true, DelayQuality = "routed",
            };
            var centre = CraftState.Orbiting("vessel:a", 1.0, 1, Orbit, null, null, true, new Dictionary<string, CraftLink>()).AsCentre(entry);
            var plain = CraftState.Orbiting("vessel:b", 1.0, 1, Orbit, null, null, true, new Dictionary<string, CraftLink>());

            var back = RoundTrip(centre, plain).Centres.Single().States;

            Assert.True(CentreRoster.Same(entry, back.Single(s => s.Id == "vessel:a").Centre));
            Assert.Null(back.Single(s => s.Id == "vessel:b").Centre);
        }

        [Fact]
        public void ARadioReadingACentreHadHeardComesBackWithItsPathAndItsHopFacts()
        {
            var reading = new ContactRadio(
                "vessel:a",
                true,
                0.62,
                new CommsDegrade { ModelId = "m", ModelName = "Model", Level = 0.3 },
                new[]
                {
                    new RadioHop("a", "relay", true, new Dictionary<string, object?> { ["ra"] = new Dictionary<string, object?> { ["band"] = "X", ["rate"] = 1200.0 } }),
                    new RadioHop("relay", "KSC", false),
                },
                SignalQuantity.DataRateHeadroom)
            {
                CapturedUt = 55.0,
            };
            var ungraded = new ContactRadio("vessel:b", false, 0.0, new CommsDegrade { ModelId = "unknown" }) { CapturedUt = 60.0 };
            var snapshot = new HeardSnapshot(new[]
            {
                new HeardAtCentre("ground:ksc", new CraftState[0], new Dictionary<string, bool>(), new[] { reading, ungraded }),
            });

            var back = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(snapshot))!.Centres.Single().Radios;

            var a = back.Single(r => r.CraftId == "vessel:a");
            Assert.Equal(55.0, a.CapturedUt);
            Assert.True(a.SaysTheSameAs(reading));
            Assert.Equal("Model", a.Degrade.ModelName);
            Assert.Equal(SignalQuantity.DataRateHeadroom, a.Quantity);
            Assert.True(a.Hops[0].ToIsCraft);
            Assert.False(a.Hops[1].ToIsCraft);
            Assert.Null(a.Hops[1].Extensions);
            var b = back.Single(r => r.CraftId == "vessel:b");
            Assert.False(b.Connected);
            Assert.Null(b.Degrade.Level);
            Assert.Empty(b.Hops);
        }

        [Fact]
        public void WhereACentreHadSeenAnObjectToBeComesBackAndSoDoesOneSeenToBeGone()
        {
            var listed = new Dictionary<string, object?>
            {
                ["vesselId"] = "junk", ["name"] = "Spent stage", ["vesselType"] = (int)VesselType.Debris, ["situation"] = 32, ["bodyIndex"] = 1,
                ["crewCount"] = 4,
                ["orbit"] = new Dictionary<string, object?> { ["sma"] = 700_000.0 },
            };
            var snapshot = new HeardSnapshot(new[]
            {
                new HeardAtCentre(
                    "ground:ksc",
                    new CraftState[0],
                    new Dictionary<string, bool>(),
                    null,
                    new[] { CraftSighting.Of("vessel:junk", 12.0, listed), CraftSighting.Gone("vessel:lost", 15.0) }),
            });

            var back = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(snapshot))!.Centres.Single().Sightings;

            var junk = back.Single(s => s.Id == "vessel:junk");
            Assert.True(junk.Exists);
            Assert.Equal(12.0, junk.CapturedUt);
            Assert.Equal("Spent stage", junk.Listed!["name"]);
            Assert.Equal((int)VesselType.Debris, junk.Listed["vesselType"]);
            Assert.Equal(1, junk.Listed["bodyIndex"]);
            Assert.False(junk.Listed.ContainsKey("crewCount"));
            Assert.Equal(700_000.0, ((Dictionary<string, object?>)junk.Listed["orbit"]!)["sma"]);
            Assert.False(back.Single(s => s.Id == "vessel:lost").Exists);
        }

        [Fact]
        public void ASaveFromBeforeReadingsWereKeptCarriesNone()
        {
            var old = new HeardSnapshot(new[] { new HeardAtCentre("ground:ksc", new CraftState[0], new Dictionary<string, bool>()) });

            Assert.Empty(HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(old))!.Centres.Single().Radios);
        }

        [Fact]
        public void ALandedCraftAGoneOneAndOneWithNoRadioEachComeBackAsWhatTheyWere()
        {
            var surface = RotatingGroundStation.FromLatitudeLongitude(10.0, 20.0, 0.0, 21_549.425, 600_000.0, 75.0);
            var landed = CraftState.Landed("vessel:l", 5.0, 1, surface, new Dictionary<string, CraftLink>());
            var gone = CraftState.Gone("vessel:g", 6.0);
            var junk = CraftState.WithoutARadio("vessel:j", 7.0, new Dictionary<string, object?> { ["vesselId"] = "j", ["vesselType"] = (int)VesselType.Debris });

            var back = RoundTrip(landed, gone, junk).Centres.Single().States.ToDictionary(s => s.Id);

            var position = back["vessel:l"].Surface!.Value.PositionAt(1234.0);
            Assert.Equal(0.0, (position - surface.PositionAt(1234.0)).Magnitude(), 3);
            Assert.False(back["vessel:g"].Exists);
            Assert.Equal(6.0, back["vessel:g"].CapturedUt);
            Assert.True(back["vessel:j"].Exists);
            Assert.False(back["vessel:j"].Plannable);
            Assert.Null(back["vessel:j"].ToPlanNode());
            Assert.Equal((int)VesselType.Debris, back["vessel:j"].Roster!["vesselType"]);
        }

        [Fact]
        public void ALandedCraftOnATiltedBodyKeepsItsSpinAxis()
        {
            var tilt = 26.1 * System.Math.PI / 180.0;
            var surface = new RotatingGroundStation(
                new Vector3d(0.0, 1.0, 0.0), 0.0, 86_164.0, 6_371_000.0, 0.0, new Vector3d(System.Math.Sin(tilt), 0.0, System.Math.Cos(tilt)));
            var landed = CraftState.Landed("vessel:l", 5.0, 1, surface, new Dictionary<string, CraftLink>());

            var back = RoundTrip(landed).Centres.Single().States.Single().Surface!.Value;

            Assert.Equal(0.0, (back.PositionAt(30_000.0) - surface.PositionAt(30_000.0)).Magnitude(), 3);
        }

        [Fact]
        public void TheEdgeOfEachCraftAtEachCentreComesBackAndASaveWithNoneCarriesNone()
        {
            var bare = new HeardSnapshot(new HeardAtCentre[0], new Dictionary<string, uint> { ["vessel:a"] = 7 });
            var edges = new Dictionary<string, IReadOnlyDictionary<string, double>>
            {
                ["ground:ksc"] = new Dictionary<string, double> { ["a"] = 350002708.5977, ["b"] = 12.0 },
                ["ground:far"] = new Dictionary<string, double> { ["a"] = 3.0 },
            };

            var back = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(bare.WithEdges(edges)))!;

            Assert.Equal(350002708.5977, back.Edges["ground:ksc"]["a"]);
            Assert.Equal(12.0, back.Edges["ground:ksc"]["b"]);
            Assert.Equal(3.0, back.Edges["ground:far"]["a"]);
            Assert.Equal(7u, back.PersistentIds["vessel:a"]);
            Assert.Empty(HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(bare))!.Edges);
        }

        [Fact]
        public void TheMeasuredDelayOfEachCraftAtEachCentreComesBackAndASaveWithNoneCarriesNone()
        {
            var bare = new HeardSnapshot(new HeardAtCentre[0]);
            var delays = new Dictionary<string, IReadOnlyDictionary<string, double>>
            {
                ["ground:ksc"] = new Dictionary<string, double> { ["a"] = 600.25, ["b"] = 0.0 },
                ["ground:far"] = new Dictionary<string, double> { ["a"] = 300.0 },
            };

            var back = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(
                bare.WithDelays(delays).WithEdges(bare.Edges).WithDepartures(bare.Departures).Marked("m")))!;

            Assert.Equal(600.25, back.Delays["ground:ksc"]["a"]);
            Assert.Equal(0.0, back.Delays["ground:ksc"]["b"]);
            Assert.Equal(300.0, back.Delays["ground:far"]["a"]);
            Assert.Empty(HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(bare))!.Delays);
        }

        /// <summary>A delay that is no number is passed over, and the rest of the save is still read.</summary>
        [Theory]
        [InlineData("\"delays\":7")]
        [InlineData("\"delays\":{\"ground:ksc\":\"x\"}")]
        [InlineData("\"delays\":{\"ground:ksc\":{\"a\":\"x\",\"b\":null}}")]
        public void ADamagedDelayLeavesTheRestOfTheSaveReadable(string damaged)
        {
            var json = "{\"version\":2,\"centres\":[],\"mark\":\"m\"," + damaged + "}";

            var back = HeardSnapshotCodec.Decode(System.Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(json)));

            Assert.Equal("m", back!.Mark);
            Assert.DoesNotContain(back.Delays, centre => centre.Value.Count > 0);
        }

        [Fact]
        public void TheMarkOfASaveComesBackAndASaveWithNoneCarriesNone()
        {
            var bare = new HeardSnapshot(new HeardAtCentre[0]);

            Assert.Equal("m1", HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(bare.Marked("m1")))!.Mark);
            Assert.Null(HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(bare))!.Mark);
        }

        [Fact]
        public void ASaveThisBuildCannotReadCarriesNothing()
        {
            Assert.Null(HeardSnapshotCodec.Decode(null));
            Assert.Null(HeardSnapshotCodec.Decode(""));
            Assert.Null(HeardSnapshotCodec.Decode("not base64 at all"));
            Assert.Null(HeardSnapshotCodec.Decode(System.Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes("{\"version\":99,\"centres\":[]}"))));
        }
    }
}
