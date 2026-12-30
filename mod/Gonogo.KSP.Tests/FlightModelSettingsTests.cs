using System;
using System.Runtime.CompilerServices;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>A setting changed from a part's menu in flight has the flight model read again, so the prediction flies on it.</summary>
    public class FlightModelSettingsTests
    {
        private static T Blank<T>() => (T)RuntimeHelpers.GetUninitializedObject(typeof(T));

        private static ulong KeyOf(PartModule module)
        {
            var key = new FlightModelKey();
            FlightModelSettings.AddModule(ref key, module);
            return key.Value;
        }

        private static void ChangesTheKey<T>(Action<T> change) where T : PartModule
        {
            var module = Blank<T>();
            var before = KeyOf(module);
            Assert.Equal(before, KeyOf(module));
            change(module);
            Assert.NotEqual(before, KeyOf(module));
        }

        [Fact]
        public void AParachutesOpeningPressure() => ChangesTheKey<ModuleParachute>(c => c.minAirPressureToOpen = 0.04f);

        [Fact]
        public void AParachutesOpeningAltitude() => ChangesTheKey<ModuleParachute>(c => c.deployAltitude = 2500f);

        [Fact]
        public void WhenAParachuteOpensItself() => ChangesTheKey<ModuleParachute>(c => c.automateSafeDeploy = 1);

        [Fact]
        public void WhetherAFinAnswersPitch() => ChangesTheKey<ModuleControlSurface>(s => s.ignorePitch = true);

        [Fact]
        public void WhetherAnAirbrakeIsOut() => ChangesTheKey<ModuleAeroSurface>(b => b.deploy = true);

        [Fact]
        public void HowFarAnAirbrakeOpens() => ChangesTheKey<ModuleAeroSurface>(b => b.aeroDeployAngle = 35f);

        [Fact]
        public void WhichWayAnAirbrakeOpens() => ChangesTheKey<ModuleAeroSurface>(b => b.brakeDeployInvert = true);

        [Fact]
        public void WhichModeAnEngineIsIn() => ChangesTheKey<MultiModeEngine>(m => m.runningPrimary = !m.runningPrimary);

        [Fact]
        public void WhetherAnEngineChangesModeByItself() => ChangesTheKey<MultiModeEngine>(m => m.autoSwitch = !m.autoSwitch);

        [Fact]
        public void WhetherFuelCrossesAPart()
        {
            var part = Blank<Part>();
            var shut = new FlightModelKey();
            FlightModelSettings.AddPart(ref shut, part);
            part.fuelCrossFeed = !part.fuelCrossFeed;
            var open = new FlightModelKey();
            FlightModelSettings.AddPart(ref open, part);
            Assert.NotEqual(shut.Value, open.Value);
        }
    }
}
