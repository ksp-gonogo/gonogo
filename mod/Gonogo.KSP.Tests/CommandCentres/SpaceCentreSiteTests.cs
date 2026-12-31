using System.Reflection;
using Gonogo.KSP.CommandCentres;
using Gonogo.KSP.Tests.Comms;
using Sitrep.Host.CommandCentres;
using Xunit;

namespace Gonogo.KSP.Tests.CommandCentres
{
    /// <summary>
    /// The game publishes its space centre before it has worked out where the
    /// space centre stands: <c>SpaceCenter.Instance</c> is set on wake, and the
    /// latitude and longitude are filled in by a later step. Read in between,
    /// both are zero, which is a real place on the map and 74 degrees from the
    /// stock launch site. A game resumed straight into a flight far from the
    /// home world never runs that later step at all, and the place is then read
    /// from where the space centre's scenery is placed.
    /// </summary>
    [Collection(CommsCoreUplinkStatics.Name)]
    public class SpaceCentreSiteTests : System.IDisposable
    {
        private static readonly SurfaceSite Stock = new SurfaceSite(-0.0972, -74.5574);

        private readonly SpaceCenter _previous = SpaceCenter.Instance;
        private SurfaceSite? _scenery;
        private int _looks;
        private double _now = 100.0;

        public void Dispose()
        {
            SpaceCenter.Instance = _previous;
        }

        private SpaceCentreLook Look() =>
            new SpaceCentreLook(
                SpaceCentreSite.Started,
                () =>
                {
                    _looks++;
                    return _scenery;
                },
                () => _now);

        [Fact]
        public void ASpaceCentreThatHasNotYetBeenPlacedHasNoKnownPosition()
        {
            SpaceCenter.Instance = UnityStandIns.Alive<SpaceCenter>();

            Assert.Null(Look().Read());
        }

        [Fact]
        public void TheSameAskIsAnsweredOnceTheSpaceCentreHasBeenPlaced()
        {
            var centre = UnityStandIns.Alive<SpaceCenter>();
            SpaceCenter.Instance = centre;
            var look = Look();
            Assert.Null(look.Read());

            Place(centre, Stock.Latitude, Stock.Longitude);

            Assert.Equal(Stock, look.Read());
        }

        [Fact]
        public void ASpaceCentreStandingAtZeroZeroIsReportedThere()
        {
            var centre = UnityStandIns.Alive<SpaceCenter>();
            SpaceCenter.Instance = centre;
            Place(centre, 0, 0);

            Assert.Equal(new SurfaceSite(0, 0), Look().Read());
        }

        [Fact]
        public void ASpaceCentreWhosePositionIsNotANumberHasNoKnownPosition()
        {
            var centre = UnityStandIns.Alive<SpaceCenter>();
            SpaceCenter.Instance = centre;
            Place(centre, double.NaN, -74.5574);

            Assert.Null(Look().Read());
        }

        [Fact]
        public void TheLastKnownPositionStandsWhileTheGameHasNoPlacedSpaceCentre()
        {
            var centre = UnityStandIns.Alive<SpaceCenter>();
            SpaceCenter.Instance = centre;
            Place(centre, 28.6, -80.6);
            var look = Look();
            var known = look.Read();

            SpaceCenter.Instance = null;
            Assert.Equal(known, look.Read());

            SpaceCenter.Instance = UnityStandIns.Alive<SpaceCenter>();
            Assert.Equal(known, look.Read());
        }

        /// <summary>A game resumed straight into a flight far from the home world: the space centre wakes and never starts.</summary>
        [Fact]
        public void ASpaceCentreThatNeverStartsIsWhereItsSceneryIsPlaced()
        {
            SpaceCenter.Instance = UnityStandIns.Alive<SpaceCenter>();
            _scenery = Stock;

            Assert.Equal(Stock, Look().Read());
        }

        [Fact]
        public void TheSpaceCentresOwnReadingWinsOverItsSceneryOnceItStarts()
        {
            var centre = UnityStandIns.Alive<SpaceCenter>();
            SpaceCenter.Instance = centre;
            _scenery = Stock;
            var look = Look();
            Assert.Equal(Stock, look.Read());

            Place(centre, 28.6, -80.6);

            Assert.Equal(new SurfaceSite(28.6, -80.6), look.Read());
        }

        [Fact]
        public void TheSceneryIsNotLookedForOnEveryRead()
        {
            SpaceCenter.Instance = UnityStandIns.Alive<SpaceCenter>();
            var look = Look();

            for (var i = 0; i < 50; i++)
            {
                Assert.Null(look.Read());
            }
            Assert.Equal(1, _looks);

            _now += SpaceCentreLook.SecondsBetweenLooks;
            _scenery = Stock;
            Assert.Equal(Stock, look.Read());
            Assert.Equal(2, _looks);

            _now += 10 * SpaceCentreLook.SecondsBetweenLooks;
            for (var i = 0; i < 50; i++)
            {
                Assert.Equal(Stock, look.Read());
            }
            Assert.Equal(2, _looks);
        }

        [Fact]
        public void AReadThatThrowsIsNoAnswerAndIsAskedAgain()
        {
            SpaceCenter.Instance = UnityStandIns.Alive<SpaceCenter>();
            var fail = true;
            var look = new SpaceCentreLook(
                () => null,
                () => fail ? throw new System.InvalidOperationException() : Stock,
                () => _now);

            Assert.Null(look.Read());

            fail = false;
            _now += SpaceCentreLook.SecondsBetweenLooks;
            Assert.Equal(Stock, look.Read());
        }

        [Fact]
        public void TheScenerysDirectionFromItsBodysCentreGivesItsLatitudeAndLongitude()
        {
            var site = SpaceCentreSite.FromRadial(157000.0, -1000.0, -570000.0);

            Assert.NotNull(site);
            Assert.Equal(-0.0972, site!.Value.Latitude, 2);
            Assert.Equal(-74.6, site.Value.Longitude, 1);
        }

        [Fact]
        public void ADirectionOfNoLengthOrNotANumberPlacesNoSpaceCentre()
        {
            Assert.Null(SpaceCentreSite.FromRadial(0.0, 0.0, 0.0));
            Assert.Null(SpaceCentreSite.FromRadial(double.NaN, 1.0, 1.0));
            Assert.Null(SpaceCentreSite.FromRadial(double.PositiveInfinity, 1.0, 1.0));
        }

        /// <summary>What <c>SpaceCenter.Start</c> leaves behind: its body, then the coordinates it read from it.</summary>
        private static void Place(SpaceCenter centre, double latitude, double longitude)
        {
            centre.cb = UnityStandIns.Alive<CelestialBody>();
            Field("latitude").SetValue(centre, latitude);
            Field("longitude").SetValue(centre, longitude);
        }

        private static FieldInfo Field(string name) =>
            typeof(SpaceCenter).GetField(name, BindingFlags.NonPublic | BindingFlags.Instance)!;
    }
}
