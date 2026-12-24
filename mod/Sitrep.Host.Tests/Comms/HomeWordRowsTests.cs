using System.Collections.Generic;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    public class HomeWordRowsTests
    {
        private const string Craft = "craft";

        private readonly HomeWordRows _rows = new HomeWordRows();
        private HomeCraftView? _view;
        private string? _source = Craft;
        private double? _seconds;

        private HomeReach Reach => new HomeReach(_ => _seconds, _ => _view, delayed: true);

        [Fact]
        public void AChangeFromACraftIsNotPublishedUntilHomeHasHeardTheCraftSinceIt()
        {
            _view = Heard(99);
            Publish(100, "alive");
            Assert.Equal("alive", Publish(200, "dead"));

            _view = Heard(199);
            Assert.Equal("alive", Publish(230, "dead"));

            _view = Heard(200);
            Assert.Equal("dead", Publish(231, "dead"));
        }

        [Fact]
        public void AChangeByACraftWithARouteIsPublishedOneSignalDelayLaterAndNotBefore()
        {
            _view = Heard(0);
            _seconds = 60;
            Publish(100, "alive");
            Publish(200, "dead");
            Assert.Equal("alive", Publish(259, "dead"));
            Assert.Equal("dead", Publish(260, "dead"));
        }

        [Fact]
        public void AChangeByACraftWithNoDelayIsPublishedAtOnce()
        {
            _view = Heard(0);
            _seconds = 0;
            Publish(100, "alive");
            Assert.Equal("dead", Publish(200, "dead"));
        }

        [Fact]
        public void EachChangeLandsInTurnAsHomeHearsThatFar()
        {
            _view = Heard(99);
            Publish(100, "a");
            Publish(200, "b");
            Publish(300, "c");

            _view = Heard(250);
            Assert.Equal("b", Publish(301, "c"));
            _view = Heard(300);
            Assert.Equal("c", Publish(302, "c"));
        }

        [Fact]
        public void ALaterChangeWithNoCraftDoesNotCarryAHeldOneThrough()
        {
            _view = Heard(99);
            Publish(100, "alive");
            Publish(200, "dead");

            _source = null;
            Assert.Equal("alive", Publish(210, "missing"));
        }

        [Fact]
        public void AChangeWithNoCraftBehindItIsPublishedAtOnce()
        {
            _source = null;
            Publish(100, "applicant");
            Assert.Equal("hired", Publish(200, "hired"));
        }

        [Fact]
        public void ARowACraftBringsIntoBeingIsAbsentUntilHeard()
        {
            _view = Heard(99);
            _rows.AsHomeKnows(None, _ => _source, 100, Reach);
            Assert.Null(Publish(200, "found"));
            _view = Heard(200);
            Assert.Equal("found", Publish(201, "found"));
        }

        [Fact]
        public void ARowACraftTakesAwayStaysUntilHeard()
        {
            _view = Heard(99);
            Publish(100, "aboard");
            var held = _rows.AsHomeKnows(None, _ => _source, 200, Reach);
            Assert.Equal("aboard", Value(held));
            _view = Heard(200);
            Assert.Empty(_rows.AsHomeKnows(None, _ => _source, 201, Reach));
        }

        [Fact]
        public void ACraftHomeKnowsIsGoneReleasesWhatItDid()
        {
            _view = Heard(99);
            Publish(100, "alive");
            Publish(200, "dead");
            _view = new HomeCraftView(CentreContactState.Gone, 99, HomeVerdictState.Gone, 0);
            Assert.Equal("dead", Publish(400, "dead"));
        }

        [Fact]
        public void ACraftDeclaredLostReleasesTheGamesOwnRecord()
        {
            _view = Heard(99);
            Publish(100, "alive");
            _view = new HomeCraftView(CentreContactState.Silent, 99, HomeVerdictState.Nominal, 0);
            Assert.Equal("alive", Publish(200, "dead"));
            _view = new HomeCraftView(CentreContactState.Silent, 99, HomeVerdictState.Lost, 1);
            Assert.Equal("dead", Publish(9000, "dead"));
        }

        [Fact]
        public void EachVersionWaitsForItsOwnCraftAndAnOlderOneNeverOverwritesANewerOne()
        {
            var views = new Dictionary<string, HomeCraftView> { ["a"] = Heard(99), ["b"] = Heard(99) };
            string Publish(double ut, string value, string source) =>
                Value(_rows.AsHomeKnows(Row(value), _ => source, ut, new HomeReach(_ => null, craft => views[craft], delayed: true)))!;

            Publish(100, "first", "a");
            Publish(200, "aboard a", "a");
            Publish(300, "aboard b", "b");

            views["b"] = Heard(300);
            Assert.Equal("aboard b", Publish(301, "aboard b", "b"));
            views["a"] = Heard(400);
            Assert.Equal("aboard b", Publish(401, "aboard b", "b"));
        }

        [Fact]
        public void ARowThatKeepsChangingStaysBoundedAndStillMovesOnAsHomeHears()
        {
            _view = Heard(0);
            Publish(1, "0");
            for (var ut = 2; ut <= 1000; ut++)
            {
                _view = Heard(System.Math.Max(0, ut - 300));
                Publish(ut, ut.ToString());
            }

            var shown = int.Parse(Publish(1001, "1000"));
            Assert.InRange(shown, 500, 701);
            Assert.True(((List<object?>)((Dictionary<string, object?>)_rows.Save()![0]!)["pending"]!).Count <= 64);

            _view = Heard(1001);
            Assert.Equal("1000", Publish(1002, "1000"));
            Assert.Null(_rows.Save());
        }

        [Fact]
        public void ARecoveredCraftIsInHandAtOnce()
        {
            _view = Heard(99);
            Publish(100, "aboard");
            Publish(200, "ashore");
            _rows.Recovered(Craft);
            Assert.Equal("ashore", Publish(201, "ashore"));
        }

        [Fact]
        public void ARecoveryIsStillKnownAfterASaveAndLoad()
        {
            _view = Heard(99);
            Publish(100, "aboard");
            Publish(200, "ashore");
            _rows.Recovered(Craft);

            var loaded = new HomeWordRows();
            loaded.Load(_rows.Save());

            Assert.Equal("ashore", Value(loaded.AsHomeKnows(Row("ashore"), _ => null, 201, Reach)));
        }

        [Fact]
        public void WithSignalDelayOffEverythingIsPublishedAsItIs()
        {
            _view = Heard(99);
            Publish(100, "alive");
            Publish(200, "dead");
            Assert.Equal("dead", Value(_rows.AsHomeKnows(Row("dead"), _ => _source, 201, new HomeReach(_ => _seconds, _ => _view, delayed: false))));
            Assert.Equal("dead", Publish(202, "dead"));
        }

        [Fact]
        public void WhatIsHeldSurvivesASaveAndLoad()
        {
            _view = Heard(99);
            Publish(100, "alive");
            Publish(200, "dead");

            var loaded = new HomeWordRows();
            loaded.Load(_rows.Save());

            Assert.Equal("alive", Value(loaded.AsHomeKnows(Row("dead"), _ => null, 210, Reach)));
            _view = Heard(200);
            Assert.Equal("dead", Value(loaded.AsHomeKnows(Row("dead"), _ => null, 211, Reach)));
        }

        private static HomeCraftView Heard(double lastContactUt) =>
            new HomeCraftView(CentreContactState.InContact, lastContactUt, HomeVerdictState.Nominal, 0);

        private static readonly List<KeyValuePair<string, Dictionary<string, object?>>> None =
            new List<KeyValuePair<string, Dictionary<string, object?>>>();

        private static List<KeyValuePair<string, Dictionary<string, object?>>> Row(string value) =>
            new List<KeyValuePair<string, Dictionary<string, object?>>>
            {
                new KeyValuePair<string, Dictionary<string, object?>>("row", new Dictionary<string, object?> { ["value"] = value }),
            };

        private static string? Value(IReadOnlyList<Dictionary<string, object?>> published) =>
            published.Count == 0 ? null : (string?)published[0]["value"];

        private string? Publish(double ut, string value) =>
            Value(_rows.AsHomeKnows(Row(value), _ => _source, ut, Reach));
    }
}
