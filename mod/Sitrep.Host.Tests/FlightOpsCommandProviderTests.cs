using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Contract.TestSupport;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// Unit tests for <see cref="FlightOpsCommandProvider"/>'s <c>Handle*</c>
    /// glue against a <see cref="FakeFlightOpsActuator"/>: proves the no-arg
    /// commands call the actuator exactly once, that the <c>"vab"</c>/<c>"sph"</c>
    /// string bridges to the correct <see cref="EditorFacilityKind"/> (and an
    /// unrecognised facility fails before the actuator is ever called), that the
    /// switch-vessel id is threaded through (and an empty id fails fast), and
    /// that actuator failure codes surface unchanged. Same KSP-free provider vs
    /// fake actuator shape as <see cref="VesselCommandProviderTests"/>.
    /// </summary>
    public class FlightOpsCommandProviderTests
    {
        [Fact]
        public void HandleRevertToLaunchCallsTheActuatorExactlyOnce()
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleRevertToLaunch(actuator, null);

            Assert.Equal(1, actuator.RevertToLaunchCallCount);
            Assert.True(result.Success);
        }

        [Fact]
        public void HandleCloseFlightResultsCallsTheActuatorExactlyOnce()
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleCloseFlightResults(actuator, null);

            Assert.Equal(1, actuator.CloseFlightResultsCallCount);
            Assert.True(result.Success);
        }

        [Fact]
        public void HandleRevertToLaunchSurfacesTheActuatorsUnavailableError()
        {
            var actuator = new FakeFlightOpsActuator { RevertToLaunchResult = CommandResult.Fail(CommandErrorCode.ModeUnavailable) };

            var result = FlightOpsCommandProvider.HandleRevertToLaunch(actuator, null);

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.ModeUnavailable, result.ErrorCode);
        }

        [Theory]
        [InlineData("vab", EditorFacilityKind.Vab)]
        [InlineData("sph", EditorFacilityKind.Sph)]
        [InlineData("VAB", EditorFacilityKind.Vab)]
        [InlineData("Sph", EditorFacilityKind.Sph)]
        [InlineData("  vab  ", EditorFacilityKind.Vab)]
        public void HandleRevertToEditorBridgesTheFacilityStringToTheCorrectKind(string editor, EditorFacilityKind expected)
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleRevertToEditor(actuator, new RevertToEditorArgs { Editor = editor });

            Assert.Equal(expected, actuator.LastRevertToEditorFacility);
            Assert.True(result.Success);
        }

        [Theory]
        [InlineData("")]
        [InlineData("hangar")]
        [InlineData("editor")]
        public void HandleRevertToEditorRejectsAnUnrecognisedFacilityBeforeEverCallingTheActuator(string editor)
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleRevertToEditor(actuator, new RevertToEditorArgs { Editor = editor });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.Range, result.ErrorCode);
            Assert.Null(actuator.LastRevertToEditorFacility);
        }

        [Fact]
        public void HandleRevertToEditorNamesTheMissingArgumentInTheRefusal()
        {
            var result = FlightOpsCommandProvider.HandleRevertToEditor(new FakeFlightOpsActuator(), new RevertToEditorArgs());

            Assert.Contains("\"editor\"", result.Detail);
            Assert.Contains("vab", result.Detail);
        }

        [Fact]
        public void HandleRevertToEditorQuotesAnUnrecognisedFacility()
        {
            var result = FlightOpsCommandProvider.HandleRevertToEditor(new FakeFlightOpsActuator(), new RevertToEditorArgs { Editor = "hangar" });

            Assert.Contains("hangar", result.Detail);
        }

        [Fact]
        public void HandleToTrackingStationCallsTheActuatorExactlyOnce()
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleToTrackingStation(actuator, null);

            Assert.Equal(1, actuator.ToTrackingStationCallCount);
            Assert.True(result.Success);
        }

        [Fact]
        public void HandleToSpaceCenterCallsTheActuatorExactlyOnce()
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleToSpaceCenter(actuator, null);

            Assert.Equal(1, actuator.ToSpaceCenterCallCount);
            Assert.True(result.Success);
        }

        [Fact]
        public void HandleToSpaceCenterSurfacesTheActuatorsWrongSceneError()
        {
            var actuator = new FakeFlightOpsActuator { ToSpaceCenterResult = CommandResult.Fail(CommandErrorCode.WrongScene) };

            var result = FlightOpsCommandProvider.HandleToSpaceCenter(actuator, null);

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.WrongScene, result.ErrorCode);
        }

        [Fact]
        public void HandleSwitchVesselPassesTheVesselIdThrough()
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleSwitchVessel(actuator, new SwitchVesselArgs { VesselId = "guid-42" });

            Assert.Equal("guid-42", actuator.LastSwitchVesselId);
            Assert.True(result.Success);
        }

        [Fact]
        public void HandleRecoverVesselPassesTheVesselIdThrough()
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleRecoverVessel(actuator, new RecoverVesselArgs { VesselId = "guid-42" });

            Assert.Equal("guid-42", actuator.LastRecoverVesselId);
            Assert.True(result.Success);
        }

        [Fact]
        public void HandleRecoverVesselRejectsAnEmptyIdBeforeEverCallingTheActuator()
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleRecoverVessel(actuator, new RecoverVesselArgs { VesselId = "" });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
            Assert.Null(actuator.LastRecoverVesselId);
        }

        [Fact]
        public void HandleRecoverVesselSurfacesTheActuatorsRefusal()
        {
            var actuator = new FakeFlightOpsActuator
            {
                RecoverVesselResult = CommandResult.Fail(CommandErrorCode.NotFound),
            };

            var result = FlightOpsCommandProvider.HandleRecoverVessel(actuator, new RecoverVesselArgs { VesselId = "gone" });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
        }

        [Fact]
        public void HandleSwitchVesselRejectsAnEmptyIdBeforeEverCallingTheActuator()
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleSwitchVessel(actuator, new SwitchVesselArgs { VesselId = "" });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
            Assert.Null(actuator.LastSwitchVesselId);
        }

        [Fact]
        public void HandleSwitchVesselSurfacesTheActuatorsNotFoundError()
        {
            var actuator = new FakeFlightOpsActuator { SwitchVesselResult = CommandResult.Fail(CommandErrorCode.NotFound) };

            var result = FlightOpsCommandProvider.HandleSwitchVessel(actuator, new SwitchVesselArgs { VesselId = "no-such-vessel" });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
        }

        [Fact]
        public void HandleRecoverCallsTheActuatorExactlyOnce()
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleRecover(actuator, null);

            Assert.Equal(1, actuator.RecoverCallCount);
            Assert.True(result.Success);
        }

        [Fact]
        public void HandleRecoverSurfacesTheActuatorsNoVesselError()
        {
            var actuator = new FakeFlightOpsActuator { RecoverResult = CommandResult.Fail(CommandErrorCode.NoVessel) };

            var result = FlightOpsCommandProvider.HandleRecover(actuator, null);

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NoVessel, result.ErrorCode);
        }

        [Fact]
        public void HandleLaunchEditorCraftThreadsTheSiteToTheActuator()
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleLaunchEditorCraft(actuator, new LaunchEditorCraftArgs { Site = "Runway" });

            Assert.True(result.Success);
            Assert.Equal("Runway", actuator.LastLaunchEditorCraftSite);
        }

        [Fact]
        public void HandleLaunchEditorCraftDefaultsAMissingSiteToTheLaunchPad()
        {
            var actuator = new FakeFlightOpsActuator();

            FlightOpsCommandProvider.HandleLaunchEditorCraft(actuator, new LaunchEditorCraftArgs { Site = "" });

            Assert.Equal("LaunchPad", actuator.LastLaunchEditorCraftSite);
        }

        [Fact]
        public void HandleLaunchEditorCraftReturnsTheActuatorsRefusal()
        {
            var actuator = new FakeFlightOpsActuator
            {
                LaunchEditorCraftResult = CommandResult.Fail(CommandErrorCode.NoVessel, "the editor holds no craft"),
            };

            var result = FlightOpsCommandProvider.HandleLaunchEditorCraft(actuator, new LaunchEditorCraftArgs());

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NoVessel, result.ErrorCode);
        }

        [Fact]
        public void HandleLaunchThreadsTheParsedArgsToTheActuator()
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleLaunch(actuator, new LaunchArgs
            {
                ShipName = "Kerbal X",
                Facility = "VAB",
                Site = "LaunchPad",
                Crew = new List<string> { "Jebediah Kerman", "Bill Kerman" },
            });

            Assert.True(result.Success);
            Assert.Equal("Kerbal X", actuator.LastLaunchShipName);
            Assert.Equal(EditorFacilityKind.Vab, actuator.LastLaunchFacility);
            Assert.Equal("LaunchPad", actuator.LastLaunchSite);
            Assert.Equal(new[] { "Jebediah Kerman", "Bill Kerman" }, actuator.LastLaunchCrew);
        }

        [Theory]
        [InlineData("")]
        [InlineData(null)]
        public void HandleLaunchRejectsAnEmptyShipNameBeforeEverCallingTheActuator(string? shipName)
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleLaunch(actuator, new LaunchArgs
            {
                ShipName = shipName!,
                Facility = "VAB",
            });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
            Assert.Null(actuator.LastLaunchShipName);
        }

        [Theory]
        [InlineData("")]
        [InlineData("hangar")]
        [InlineData("launchpad")]
        public void HandleLaunchRejectsAnUnrecognisedFacilityBeforeEverCallingTheActuator(string facility)
        {
            var actuator = new FakeFlightOpsActuator();

            var result = FlightOpsCommandProvider.HandleLaunch(actuator, new LaunchArgs
            {
                ShipName = "Kerbal X",
                Facility = facility,
            });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.Range, result.ErrorCode);
            Assert.Null(actuator.LastLaunchFacility);
        }

        [Theory]
        [InlineData("sph", EditorFacilityKind.Sph)]
        [InlineData("VAB", EditorFacilityKind.Vab)]
        public void HandleLaunchBridgesTheFacilityStringCaseInsensitively(string facility, EditorFacilityKind expected)
        {
            var actuator = new FakeFlightOpsActuator();

            FlightOpsCommandProvider.HandleLaunch(actuator, new LaunchArgs
            {
                ShipName = "Kerbal X",
                Facility = facility,
            });

            Assert.Equal(expected, actuator.LastLaunchFacility);
        }

        [Fact]
        public void HandleLaunchNormalisesANullCrewToAnEmptyList()
        {
            var actuator = new FakeFlightOpsActuator();

            FlightOpsCommandProvider.HandleLaunch(actuator, new LaunchArgs
            {
                ShipName = "Kerbal X",
                Facility = "VAB",
                Crew = null!,
            });

            Assert.NotNull(actuator.LastLaunchCrew);
            Assert.Empty(actuator.LastLaunchCrew!);
        }

        [Fact]
        public void HandleLaunchSurfacesTheActuatorsUnavailableError()
        {
            var actuator = new FakeFlightOpsActuator { LaunchResult = CommandResult.Fail(CommandErrorCode.ModeUnavailable) };

            var result = FlightOpsCommandProvider.HandleLaunch(actuator, new LaunchArgs
            {
                ShipName = "Kerbal X",
                Facility = "VAB",
            });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.ModeUnavailable, result.ErrorCode);
        }
    
        private sealed class RecordingLaunchHandler : ILaunchHandler
        {
            private readonly Func<LaunchRequest, CommandResult?> _answer;

            public RecordingLaunchHandler(string id, Func<LaunchRequest, CommandResult?> answer)
            {
                ProviderId = id;
                _answer = answer;
            }

            public string ProviderId { get; }

            public List<LaunchRequest> Offered { get; } = new List<LaunchRequest>();

            public CommandResult? TryLaunch(LaunchRequest request)
            {
                Offered.Add(request);
                return _answer(request);
            }
        }

        private static LaunchArgs KerbalX() => new LaunchArgs
        {
            ShipName = "Kerbal X",
            Facility = "vab",
            Site = "LaunchPad",
            Crew = new List<string> { "Jebediah Kerman" },
        };

        [Fact]
        public void AClaimingHandlerPerformsTheLaunchAndTheCraftFileIsNeverLoaded()
        {
            var actuator = new FakeFlightOpsActuator();
            var handler = new RecordingLaunchHandler("career", _ => CommandResult.Ok());

            var result = FlightOpsCommandProvider.HandleLaunch(actuator, KerbalX(), new object?[] { handler });

            Assert.True(result.Success);
            Assert.Null(actuator.LastLaunchShipName);
            Assert.Equal(1, actuator.FollowLaunchCallCount);
            var request = Assert.Single(handler.Offered);
            Assert.Equal("Kerbal X", request.ShipName);
            Assert.Equal("VAB", request.Facility);
            Assert.Equal("LaunchPad", request.Site);
            Assert.Equal(new[] { "Jebediah Kerman" }, request.Crew);
        }

        [Fact]
        public void AHandlersRefusalIsTheLaunchsAnswerAndNothingFallsBack()
        {
            var actuator = new FakeFlightOpsActuator();
            var handler = new RecordingLaunchHandler("career", _ => CommandResult.Fail(CommandErrorCode.NotClearToProceed, "not rolled out"));

            var result = FlightOpsCommandProvider.HandleLaunch(actuator, KerbalX(), new object?[] { handler });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotClearToProceed, result.ErrorCode);
            Assert.Null(actuator.LastLaunchShipName);
            Assert.Equal(0, actuator.FollowLaunchCallCount);
        }

        [Fact]
        public void WithEveryHandlerDecliningTheCraftFileIsLaunched()
        {
            var actuator = new FakeFlightOpsActuator();
            var first = new RecordingLaunchHandler("a", _ => null);
            var second = new RecordingLaunchHandler("b", _ => null);

            var result = FlightOpsCommandProvider.HandleLaunch(actuator, KerbalX(), new object?[] { first, "not a handler", null, second });

            Assert.True(result.Success);
            Assert.Single(first.Offered);
            Assert.Single(second.Offered);
            Assert.Equal("Kerbal X", actuator.LastLaunchShipName);
            Assert.Equal(0, actuator.FollowLaunchCallCount);
        }

        [Fact]
        public void TheFirstHandlerToClaimTheLaunchIsTheOnlyOneThatRuns()
        {
            var actuator = new FakeFlightOpsActuator();
            var first = new RecordingLaunchHandler("a", _ => CommandResult.Ok());
            var second = new RecordingLaunchHandler("b", _ => CommandResult.Ok());

            FlightOpsCommandProvider.HandleLaunch(actuator, KerbalX(), new object?[] { first, second });

            Assert.Single(first.Offered);
            Assert.Empty(second.Offered);
        }

        [Fact]
        public void NoHandlerIsOfferedALaunchTheSceneRefuses()
        {
            var actuator = new FakeFlightOpsActuator
            {
                LaunchRefusalResult = CommandResult.Fail(CommandErrorCode.WrongScene, "the game is in the flight scene"),
            };
            var handler = new RecordingLaunchHandler("career", _ => CommandResult.Ok());

            var result = FlightOpsCommandProvider.HandleLaunch(actuator, KerbalX(), new object?[] { handler });

            Assert.Equal(CommandErrorCode.WrongScene, result.ErrorCode);
            Assert.Empty(handler.Offered);
            Assert.Null(actuator.LastLaunchShipName);
        }

        [Fact]
        public void AHandlerThatThrowsRefusesTheLaunchRatherThanFallingBackToTheCraftFile()
        {
            var actuator = new FakeFlightOpsActuator();
            var handler = new RecordingLaunchHandler("career", _ => throw new InvalidOperationException("boom"));

            var result = FlightOpsCommandProvider.HandleLaunch(actuator, KerbalX(), new object?[] { handler });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.ModeUnavailable, result.ErrorCode);
            Assert.Null(actuator.LastLaunchShipName);
        }

        [Fact]
        public void AnEmptySiteReachesAHandlerAsTheLaunchPad()
        {
            var actuator = new FakeFlightOpsActuator();
            var handler = new RecordingLaunchHandler("career", _ => CommandResult.Ok());
            var args = KerbalX();
            args.Site = "";

            FlightOpsCommandProvider.HandleLaunch(actuator, args, new object?[] { handler });

            Assert.Equal("LaunchPad", Assert.Single(handler.Offered).Site);
        }

        private sealed class QuotingLaunchHandler : ILaunchHandler, ILaunchCostQuote
        {
            private readonly Func<string, string, double?> _quote;

            public QuotingLaunchHandler(Func<string, string, double?> quote) => _quote = quote;

            public string ProviderId => "career";

            public CommandResult? TryLaunch(LaunchRequest request) => null;

            public double? LaunchCost(string shipName, string facility) => _quote(shipName, facility);
        }

        [Fact]
        public void AHandlerThatQuotesALaunchItPaidForPricesItAtNothing()
        {
            var handler = new QuotingLaunchHandler((ship, facility) => ship == "Kerbal X" && facility == "VAB" ? 0 : (double?)null);

            Assert.Equal(0, LaunchCostQuoteConformance.AssertQuoteContract(handler, "Kerbal X", "VAB"));
            Assert.Null(LaunchCostQuoteConformance.AssertQuoteContract(handler, "Kerbal Y", "VAB"));
            Assert.Equal(0, FlightOpsCommandProvider.QuotedLaunchCost(new object?[] { handler }, "Kerbal X", "VAB"));
            Assert.Null(FlightOpsCommandProvider.QuotedLaunchCost(new object?[] { handler }, "Kerbal Y", "VAB"));
        }

        [Fact]
        public void TheQuoteConformanceAssertionRefusesAQuoteThatBreaksTheContract()
        {
            var calls = 0;
            var unstable = new QuotingLaunchHandler((_, _) => ++calls);

            Assert.ThrowsAny<Exception>(() => LaunchCostQuoteConformance.AssertQuoteContract(
                new QuotingLaunchHandler((_, _) => throw new InvalidOperationException("boom")), "Kerbal X", "VAB"));
            Assert.ThrowsAny<Exception>(() => LaunchCostQuoteConformance.AssertQuoteContract(
                new QuotingLaunchHandler((_, _) => double.NaN), "Kerbal X", "VAB"));
            Assert.ThrowsAny<Exception>(() => LaunchCostQuoteConformance.AssertQuoteContract(
                new QuotingLaunchHandler((_, _) => -1), "Kerbal X", "VAB"));
            Assert.ThrowsAny<Exception>(() => LaunchCostQuoteConformance.AssertQuoteContract(unstable, "Kerbal X", "VAB"));
        }

        [Fact]
        public void AHandlerWithNoQuoteLeavesTheCraftCostToStand()
        {
            var handler = new RecordingLaunchHandler("career", _ => CommandResult.Ok());

            Assert.Null(FlightOpsCommandProvider.QuotedLaunchCost(new object?[] { handler }, "Kerbal X", "VAB"));
            Assert.Null(FlightOpsCommandProvider.QuotedLaunchCost(null, "Kerbal X", "VAB"));
        }

        [Fact]
        public void TheFirstHandlerThatQuotesAFigureIsTheOnePublished()
        {
            var declines = new QuotingLaunchHandler((_, _) => null);
            var throws = new QuotingLaunchHandler((_, _) => throw new InvalidOperationException("boom"));
            var nonsense = new QuotingLaunchHandler((_, _) => double.NaN);
            var negative = new QuotingLaunchHandler((_, _) => -5);
            var quotes = new QuotingLaunchHandler((_, _) => 1200);
            var later = new QuotingLaunchHandler((_, _) => 7);

            Assert.Equal(1200, FlightOpsCommandProvider.QuotedLaunchCost(
                new object?[] { declines, throws, nonsense, negative, quotes, later }, "Kerbal X", "VAB"));
        }
    }
}
