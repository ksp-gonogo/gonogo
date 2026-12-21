using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Sitrep.Propagation;
using Sitrep.Propagation.Visibility;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    public class CraftCameraPartsTests
    {
        private const double KerbinMu = 3.5316e12;
        private const int Kerbin = 1;

        private static readonly OrbitElements Orbit = new OrbitElements(700_000.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, KerbinMu);

        private sealed class Cameras : ICraftCameraParts
        {
            private readonly Func<string, IReadOnlyList<uint>?> _say;

            public Cameras(Func<string, IReadOnlyList<uint>?> say) => _say = say;

            public string ProviderId => "test-cameras";

            public IReadOnlyList<uint>? CameraPartsOf(string vesselId) => _say(vesselId);
        }

        private static ContactGameLook Look() =>
            new ContactGameLook(
                new[]
                {
                    ContactGameNode.OrbitingCraft("vessel:a", Kerbin, Orbit),
                    ContactGameNode.GroundStation(
                        "ground:ksc", Kerbin, RotatingGroundStation.FromLatitudeLongitude(0.0, 0.0, 0.0, 21_549.425, 600_000.0, 0.0)),
                },
                new SystemBody[0],
                Kerbin,
                (_, __) => 0.0);

        private static IReadOnlyDictionary<string, IReadOnlyDictionary<string, object?>> Roster(params string[]? cameras) =>
            new Dictionary<string, IReadOnlyDictionary<string, object?>>
            {
                ["vessel:a"] = new Dictionary<string, object?>
                {
                    ["vesselId"] = "a", ["name"] = "a", ["vesselType"] = (int)VesselType.Probe, [CraftCameraParts.Fact] = cameras,
                },
            };

        [Fact]
        public void TheIdsEveryProviderNamesAreSaidOnceEachInNumericOrderAsStrings()
        {
            var providers = new ICraftCameraParts[]
            {
                new Cameras(_ => new uint[] { 4_000_000_000, 7 }),
                new Cameras(_ => null),
                new Cameras(_ => new uint[] { 30, 7 }),
            };

            Assert.Equal(new[] { "7", "30", "4000000000" }, CraftCameraParts.Said(providers, "a"));
        }

        [Fact]
        public void ACraftNoProviderSaysAnythingOfIsNotSaidAndOneSaidToCarryNoneIsEmpty()
        {
            Assert.Null(CraftCameraParts.Said(new ICraftCameraParts[] { new Cameras(_ => null) }, "a"));
            Assert.Null(CraftCameraParts.Said(new ICraftCameraParts[0], "a"));
            Assert.Empty(CraftCameraParts.Said(new ICraftCameraParts[] { new Cameras(_ => new uint[0]) }, "a")!);
        }

        [Fact]
        public void AProviderThatThrowsCountsAsNotSaying()
        {
            var providers = new ICraftCameraParts[] { new Cameras(_ => throw new InvalidOperationException()), new Cameras(_ => new uint[] { 5 }) };

            Assert.Equal(new[] { "5" }, CraftCameraParts.Said(providers, "a"));
        }

        [Fact]
        public void AKernelThatNeverDeclaredTheCapabilityHasNoProviders()
        {
            Assert.Empty(CraftCameraParts.Providers(new Kernel()));
            Assert.Empty(CraftCameraParts.Providers(null));
        }

        [Fact]
        public void TheProvidersRegisteredUnderTheCapabilityAreAllAsked()
        {
            var kernel = new Kernel();
            kernel.RegisterCapability(new CapabilityDescriptor { Id = CraftCameraPartsCapability.Id, Exclusive = false });
            kernel.RegisterProvider(new ProviderRegistration { Capability = CraftCameraPartsCapability.Id, Id = "one", Factory = _ => new Cameras(_ => new uint[] { 1 }) });
            kernel.RegisterProvider(new ProviderRegistration { Capability = CraftCameraPartsCapability.Id, Id = "two", Factory = _ => new Cameras(_ => new uint[] { 2 }) });
            kernel.Resolve(new ResolveOptions { KernelVersion = "1.0.0" });

            Assert.Equal(new[] { "1", "2" }, CraftCameraParts.Said(CraftCameraParts.Providers(kernel), "a"));
        }

        [Fact]
        public void TwoListsAreTheSameWhenTheyNameTheSamePartsInAnyOrderAndAnyKindOfList()
        {
            Assert.True(CraftCameraParts.Same(new[] { "1", "2" }, new List<object?> { "2", "1" }));
            Assert.False(CraftCameraParts.Same(new[] { "1", "2" }, new[] { "1" }));
            Assert.False(CraftCameraParts.Same(new[] { "1" }, new[] { "1", "2" }));
            Assert.False(CraftCameraParts.Same(new[] { "1", "2" }, new[] { "1", "3" }));
            Assert.False(CraftCameraParts.Same(null, new string[0]));
            Assert.True(CraftCameraParts.Same(null, null));
        }

        /// <summary>A split leaves the craft's name, situation and orbit as they were, so nothing else would have it read before its refresh.</summary>
        [Fact]
        public void ACraftThatLosesACameraPartIsReadAgainAtOnce()
        {
            var recorder = new CraftStateRecorder();
            recorder.Capture(Look(), 0.0, null, Roster("1", "2"));
            Assert.Empty(recorder.Capture(Look(), 1.0, null, Roster("2", "1")).States);

            var split = recorder.Capture(Look(), 2.0, null, Roster("1")).States.Single();

            Assert.Equal(new[] { "1" }, split.Roster![CraftCameraParts.Fact]);
            Assert.Equal(2.0, split.CapturedUt);
        }

        [Fact]
        public void ACraftNobodySaysTheCamerasOfAnyMoreIsNotReadAgainForIt()
        {
            var recorder = new CraftStateRecorder();
            recorder.Capture(Look(), 0.0, null, Roster("1", "2"));

            Assert.Empty(recorder.Capture(Look(), 1.0, null, Roster(null)).States);
        }

        [Fact]
        public void ACraftWhoseCamerasAreSaidForTheFirstTimeIsReadAgain()
        {
            var recorder = new CraftStateRecorder();
            recorder.Capture(Look(), 0.0, null, Roster(null));

            var said = recorder.Capture(Look(), 1.0, null, Roster("1")).States.Single();

            Assert.Equal(new[] { "1" }, said.Roster![CraftCameraParts.Fact]);
        }

        private static CraftState Heard(double ut, params string[]? cameras) =>
            CraftState.Orbiting("vessel:a", ut, Kerbin, Orbit, null, null, true, new Dictionary<string, CraftLink>())
                .Listed(new Dictionary<string, object?> { ["vesselId"] = "a", ["name"] = "at " + ut, [CraftCameraParts.Fact] = cameras });

        [Fact]
        public void AReportThatSaysNothingOfTheCamerasKeepsTheOnesLastHeardAndTakesTheRest()
        {
            var before = Heard(1.0, "1", "2");

            var now = Heard(2.0, null).ListedAsBefore(before);

            Assert.Equal(new[] { "1", "2" }, now.Roster![CraftCameraParts.Fact]);
            Assert.Equal("at 2", now.Roster["name"]);
            Assert.Equal(2.0, now.CapturedUt);
        }

        [Fact]
        public void AReportThatNamesTheCamerasReplacesTheOnesLastHeardEvenWithNone()
        {
            var before = Heard(1.0, "1", "2");

            Assert.Equal(new[] { "2" }, Heard(2.0, "2").ListedAsBefore(before).Roster![CraftCameraParts.Fact]);
            Assert.Empty((string[])Heard(2.0).ListedAsBefore(before).Roster![CraftCameraParts.Fact]!);
        }

        [Fact]
        public void TheLastWordOfAGoneCraftKeepsTheCamerasLastHeardAndStaysItsEnd()
        {
            var before = Heard(1.0, "1");
            var gone = CraftState.Gone("vessel:a", 2.0, CraftEnd.Destroyed, new Dictionary<string, object?> { ["vesselId"] = "a", [CraftCameraParts.Fact] = null });

            var now = gone.ListedAsBefore(before);

            Assert.False(now.Exists);
            Assert.Equal(CraftEnd.Destroyed, now.End);
            Assert.Equal(new[] { "1" }, now.Roster![CraftCameraParts.Fact]);
        }

        [Fact]
        public void ASightingLeavesTheCamerasAsTheyWereLastHeard()
        {
            var heard = Heard(1.0, "1", "2");
            var seen = CraftSighting.Of(
                "vessel:a", 5.0, new Dictionary<string, object?> { ["vesselId"] = "a", ["name"] = "seen", [CraftCameraParts.Fact] = new[] { "9" } });

            var known = CraftSighting.Known(heard, seen)!;

            Assert.Equal(new[] { "1", "2" }, known.Roster![CraftCameraParts.Fact]);
            Assert.False(seen.Listed!.ContainsKey(CraftCameraParts.Fact));
        }

        [Fact]
        public void AnObjectOnlyEverSeenHasNoCamerasSaid()
        {
            var seen = CraftSighting.Of("vessel:a", 5.0, new Dictionary<string, object?> { ["vesselId"] = "a", [CraftCameraParts.Fact] = new[] { "9" } });

            var known = CraftSighting.Known(null, seen)!;

            Assert.True(known.Roster!.ContainsKey(CraftCameraParts.Fact));
            Assert.Null(known.Roster[CraftCameraParts.Fact]);
        }

        [Fact]
        public void TheCamerasACentreHeardComeBackFromASaveNamingTheSameParts()
        {
            var encoded = HeardSnapshotCodec.Encode(new HeardSnapshot(new[]
            {
                new HeardAtCentre("ground:ksc", new[] { Heard(1.0, "7", "4000000000") }, new Dictionary<string, bool>()),
            }));

            var back = HeardSnapshotCodec.Decode(encoded)!.Centres.Single().States.Single();

            Assert.True(CraftCameraParts.Same(new[] { "7", "4000000000" }, back.Roster![CraftCameraParts.Fact]));
            Assert.Equal(new object?[] { "7", "4000000000" }, ((IEnumerable<object?>)back.Roster[CraftCameraParts.Fact]!).ToArray());
        }
    }
}
