using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using Expansions.Serenity;
using Gonogo.KSP;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Gonogo.KSP.Tests.Robotics
{
    /// <summary>
    /// The <c>robotics.servos</c> capture, exercised end to end from real
    /// Breaking Ground servo modules to the payload the Topic publishes:
    /// <see cref="ServoCapture"/> produces the raw entries and
    /// <see cref="BreakingGroundViewProvider.BuildRobotics"/> maps them, so a
    /// servo missing here is a servo an operator never sees.
    ///
    /// <para>The modules are real <c>Expansions.Serenity</c> types, constructed
    /// headlessly against the reference assemblies. They never join a scene and
    /// nothing calls into physics; the fields this reads are plain
    /// <c>KSPField</c>s. That is the whole reason
    /// <c>KspHost.BuildPartsRobotics</c>' per-part half was carved out into
    /// <see cref="ServoCapture"/>: the surrounding walk needs a live
    /// <c>Vessel</c> and can never be entered from a test.</para>
    /// </summary>
    public class ServoCaptureTests
    {
        private static IDictionary<string, object?>[] Publish(params BaseServo[] servos)
        {
            var raw = ServoCapture.BuildEntries(servos, "Robotic Part", "77");
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["parts"] = new Dictionary<string, object?> { ["robotics"] = raw },
                },
            };

            var published = BreakingGroundViewProvider.BuildRobotics(snapshot);
            var list = Assert.IsType<List<object?>>(published);
            return list.Select(e => Assert.IsType<Dictionary<string, object?>>(e))
                       .Cast<IDictionary<string, object?>>()
                       .ToArray();
        }

        /// <summary>
        /// <c>ModuleRoboticRotationServo</c> is a sibling of
        /// <c>ModuleRoboticServoHinge</c> under <see cref="BaseServo"/>, not a
        /// subclass, so a per-kind scan would never see one: a craft's rotation
        /// servos would be dropped before they reached the wire, while the
        /// actuator - which already resolves through <see cref="BaseServo"/> -
        /// would happily lock or unlock them.
        /// </summary>
        [Fact]
        public void ARotationServoReachesThePublishedPayload()
        {
            var hinge = new ModuleRoboticServoHinge { targetAngle = 20f, traverseVelocity = 30f };
            var rotation = new ModuleRoboticRotationServo { targetAngle = 180f, traverseVelocity = 45f };

            var published = Publish(hinge, rotation);

            var entry = Assert.Single(published, e => (string?)e["type"] == "rotationServo");
            Assert.Equal(180.0, (double?)entry["targetAngle"]);
            Assert.Equal(45.0, (double?)entry["traverseVelocity"]);
            Assert.Equal(2, published.Length);
        }

        [Fact]
        public void EachKindKeepsTheReadingsOnlyItHas()
        {
            var rotor = new ModuleRoboticServoRotor
            {
                currentRPM = 99f, rpmLimit = 60f,
                brakePercentage = 100f, rotateCounterClockwise = true, maxTorque = 30f,
            };
            Turning(rotor, 12.5f);
            var piston = new ModuleRoboticServoPiston { currentExtension = 0.4f, targetExtension = 0.9f, traverseVelocity = 1.5f };

            var published = Publish(rotor, piston);

            var rotorEntry = Assert.Single(published, e => (string?)e["type"] == "rotor");
            Assert.Equal(12.5, (double?)rotorEntry["currentRPM"]);
            Assert.Equal(30.0, (double?)rotorEntry["maxTorque"]);
            Assert.Equal(true, (bool?)rotorEntry["counterClockwise"]);
            Assert.Equal(12.5 / 60.0, ((double?)rotorEntry["normalizedOutput"])!.Value, 6);
            // A rotor spins; it has no position to be at.
            Assert.Null(rotorEntry["currentAngle"]);
            Assert.Null(rotorEntry["currentExtension"]);

            var pistonEntry = Assert.Single(published, e => (string?)e["type"] == "piston");
            // 0.4f and 0.9f do not survive the widen to double exactly.
            Assert.Equal(0.4, ((double?)pistonEntry["currentExtension"])!.Value, 6);
            Assert.Equal(0.9, ((double?)pistonEntry["targetExtension"])!.Value, 6);
            Assert.Null(pistonEntry["currentAngle"]);
            Assert.Null(pistonEntry["currentRPM"]);
        }

        /// <summary>
        /// The game refreshes a servo's own angle and speed fields only while its part
        /// menu is open, so what they hold otherwise is from the last time it was.
        /// </summary>
        [Fact]
        public void AServosMenuReadingsAreNeverPublished()
        {
            var published = Publish(
                new ModuleRoboticServoHinge { currentAngle = 90f, modelInitialAngle = 90f },
                new ModuleRoboticRotationServo { currentAngle = 135f },
                new ModuleRoboticServoRotor { currentRPM = 99f });

            // None of these has a joint to read, which is no angle rather than one of zero.
            Assert.Null(published[0]["currentAngle"]);
            Assert.Null(published[1]["currentAngle"]);
            Assert.Equal(0.0, (double?)published[2]["currentRPM"]);
        }

        /// <summary>A hinge is modelled part way open, so its angle counts from there; a rotation servo's counts from its joint alone.</summary>
        [Fact]
        public void AJointsTurnIsReadAsTheAngleTheGamesMenuShows()
        {
            Assert.Equal(40.0, ServoMotion.AngleAt(new ModuleRoboticServoHinge { modelInitialAngle = 90f }, -50.0));
            Assert.Equal(-50.0, ServoMotion.AngleAt(new ModuleRoboticRotationServo(), -50.0));
            Assert.Null(ServoMotion.AngleAt(new ModuleRoboticServoHinge { modelInitialAngle = 90f }, null));
        }

        /// <summary>The live readings are not public, so a game version that renamed one would leave it out of every payload.</summary>
        [Fact]
        public void EveryLiveReadingIsFoundInThisGameVersion() => Assert.True(ServoMotion.EveryReadingFound);

        private static void Turning(BaseServo servo, float rate) =>
            typeof(BaseServo).GetField("transformRateOfMotion", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(servo, rate);

        [Fact]
        public void EveryServoCarriesTheCommonLockAndMotorState()
        {
            var published = Publish(new ModuleRoboticRotationServo());
            // Without this the loop below passes by never running.
            Assert.NotEmpty(published);

            foreach (var entry in published)
            {
                Assert.Equal("Robotic Part", entry["partName"]);
                Assert.Equal("77", entry["partId"]);
                Assert.NotNull(entry["servoIsLocked"]);
                Assert.NotNull(entry["servoIsMotorized"]);
                Assert.NotNull(entry["servoMotorIsEngaged"]);
                Assert.NotNull(entry["servoMotorLimit"]);
            }
        }

        private static ConfigNode Saved(params (string Name, string Value)[] values)
        {
            var node = new ConfigNode("MODULE");
            foreach (var (name, value) in values)
            {
                node.AddValue(name, value);
            }
            return node;
        }

        private static IDictionary<string, object?> SavedEntry(BaseServo built, params (string Name, string Value)[] values) =>
            ServoCapture.BuildSavedEntry(built, Saved(values), "Robotic Part", "77");

        /// <summary>The values are the save's, over a prefab that says otherwise.</summary>
        [Fact]
        public void ASavedHingeIsAtTheAngleItWasSavedAtAndSaysNothingOfItsMotion()
        {
            var entry = SavedEntry(
                new ModuleRoboticServoHinge { mainAxis = "X", targetAngle = 10f, traverseVelocity = 1f },
                ("servoIsLocked", "True"), ("servoIsMotorized", "False"), ("servoMotorIsEngaged", "False"), ("servoMotorLimit", "40"),
                ("targetAngle", "-60"), ("traverseVelocity", "90"),
                ("servoTransformPosition", "0,0,0"), ("servoTransformRotation", "-0.382683456,0,0,0.923879504"));

            Assert.Equal("hinge", entry["type"]);
            Assert.Equal("Robotic Part", entry["partName"]);
            Assert.Equal("77", entry["partId"]);
            Assert.Equal(true, entry["servoIsLocked"]);
            Assert.Equal(false, entry["servoIsMotorized"]);
            Assert.Equal(false, entry["servoMotorIsEngaged"]);
            Assert.Equal(40.0, entry["servoMotorLimit"]);
            Assert.Equal(-60.0, entry["targetAngle"]);
            Assert.Equal(90.0, entry["traverseVelocity"]);
            Assert.Equal(-45.0, (double)entry["currentAngle"]!, 3);
            Assert.Null(entry["motorState"]);
            Assert.Null(entry["currentRPM"]);
        }

        /// <summary>A hinge whose model stands open at rest reads its angle from there, as the game does.</summary>
        [Fact]
        public void ASavedHingeCountsTheAngleItsModelStartsAt()
        {
            var entry = SavedEntry(
                new ModuleRoboticServoHinge { mainAxis = "Z", modelInitialAngle = 90f },
                ("servoTransformRotation", "0,0,-0.382683456,0.923879504"));

            Assert.Equal(45.0, (double)entry["currentAngle"]!, 3);
        }

        [Theory]
        [InlineData("0,0.965925813,0,0.258819073", 150.0)]
        [InlineData("0,-0.965925813,0,0.258819073", -150.0)]
        [InlineData("0,0.965925813,0,-0.258819073", -150.0)]
        public void ASavedRotationServoIsAtTheAngleItWasSavedAt(string rotation, double angle)
        {
            var entry = SavedEntry(new ModuleRoboticRotationServo { mainAxis = "Y" }, ("targetAngle", "170"), ("servoTransformRotation", rotation));

            Assert.Equal("rotationServo", entry["type"]);
            Assert.Equal(angle, (double)entry["currentAngle"]!, 3);
            Assert.Equal(170.0, entry["targetAngle"]);
        }

        [Fact]
        public void ASavedPistonIsAsFarOutAsItWasSaved()
        {
            var entry = SavedEntry(
                new ModuleRoboticServoPiston { mainAxis = "Y" },
                ("targetExtension", "1.5"), ("traverseVelocity", "0.25"), ("servoTransformPosition", "0,1.25,0"), ("servoTransformRotation", "0,0,0,1"));

            Assert.Equal("piston", entry["type"]);
            Assert.Equal(1.25, entry["currentExtension"]);
            Assert.Equal(1.5, entry["targetExtension"]);
            Assert.Equal(0.25, entry["traverseVelocity"]);
            Assert.Null(entry["currentAngle"]);
        }

        [Fact]
        public void ASavedRotorHasItsSettingsAndNoSpeedOrOutput()
        {
            var entry = SavedEntry(
                new ModuleRoboticServoRotor { mainAxis = "Y", maxMotorOutput = 200f, currentRPM = 12f },
                ("servoMotorSize", "50"), ("rpmLimit", "300"), ("brakePercentage", "25"), ("rotateCounterClockwise", "True"),
                ("servoTransformRotation", "0,0.5,0,0.866025388"));

            Assert.Equal("rotor", entry["type"]);
            Assert.Equal(300.0, entry["rpmLimit"]);
            Assert.Equal(25.0, entry["brakePercentage"]);
            Assert.Equal(true, entry["counterClockwise"]);
            Assert.Equal(100.0, entry["maxTorque"]);
            Assert.Null(entry["currentRPM"]);
            Assert.Null(entry["normalizedOutput"]);
            Assert.Null(entry["motorState"]);
            Assert.Null(entry["currentAngle"]);
        }

        /// <summary>A setting the save does not name loads as the part was built with it; a pose it does not hold is not known.</summary>
        [Theory]
        [InlineData(null)]
        [InlineData("0,0,0,0")]
        [InlineData("0,0,x,1")]
        [InlineData("0,0,1")]
        public void AServoSavedWithNoPoseHasNoPosition(string? rotation)
        {
            var values = rotation == null ? Array.Empty<(string, string)>() : new[] { ("servoTransformRotation", rotation) };
            var hinge = SavedEntry(new ModuleRoboticServoHinge { mainAxis = "X", targetAngle = 15f, servoMotorLimit = 80f }, values);

            Assert.Null(hinge["currentAngle"]);
            Assert.Equal(15.0, hinge["targetAngle"]);
            Assert.Equal(80.0, hinge["servoMotorLimit"]);
            Assert.Null(SavedEntry(new ModuleRoboticServoPiston { mainAxis = "Y" }, values)["currentExtension"]);
        }

        [Fact]
        public void EveryServoKindIsSavedUnderTheKindAndKeysItIsLoadedUnder()
        {
            var kinds = ConcreteServoTypes();
            Assert.True(kinds.Count >= 4);
            foreach (var kind in kinds)
            {
                var servo = (BaseServo)Activator.CreateInstance(kind)!;
                var loaded = (IDictionary<string, object?>)Assert.Single(ServoCapture.BuildEntries(new[] { servo }, "p", "1"))!;
                var saved = ServoCapture.BuildSavedEntry(servo, Saved(), "p", "1");

                Assert.Equal(loaded["type"], saved["type"]);
                Assert.Equal(loaded.Keys.OrderBy(k => k), saved.Keys.OrderBy(k => k));
            }
        }

        /// <summary>
        /// The guard against the defect coming back. The set of servo kinds is
        /// read out of the game's own assembly rather than written down here,
        /// so a kind KSP adds fails this test until the capture names it and
        /// gives it whatever readings it alone has. A written-down list is what
        /// went wrong the first time and it would go wrong again.
        ///
        /// <para>The <c>>= 4</c> floor guards the instrument, not the
        /// behaviour: reflecting over a 10MB assembly with a five-DLL reference
        /// set can come back short, and a discovery loop that found nothing
        /// would otherwise pass by having asked nothing.</para>
        /// </summary>
        [Fact]
        public void EveryServoKindTheGameShipsIsNamedByTheCapture()
        {
            var kinds = ConcreteServoTypes()
                .Select(t =>
                {
                    var servo = (BaseServo)Activator.CreateInstance(t)!;
                    var entry = (IDictionary<string, object?>)Assert.Single(ServoCapture.BuildEntries(new[] { servo }, "p", "1"))!;
                    return (Type: t, Kind: (string?)entry["type"]);
                })
                .ToList();

            Assert.True(kinds.Count >= 4,
                $"only {kinds.Count} BaseServo subclasses were reachable by reflection: the discovery, not the capture, is what failed here");

            var unnamed = kinds.Where(k => k.Kind == null || k.Kind == ServoCapture.UnnamedKind).ToList();
            Assert.True(unnamed.Count == 0,
                "these servo kinds reach the wire with no kind of their own, so no readout can tell them apart: "
                + string.Join(", ", unnamed.Select(u => u.Type.Name)));

            var duplicated = kinds.GroupBy(k => k.Kind).Where(g => g.Count() > 1).ToList();
            Assert.True(duplicated.Count == 0,
                "two servo kinds share one wire type: "
                + string.Join("; ", duplicated.Select(g => g.Key + " <- " + string.Join(", ", g.Select(k => k.Type.Name)))));
        }

        /// <summary>
        /// The half of the capture no test can enter: <c>BuildPartsRobotics</c>
        /// walks a live <c>Vessel</c>, so which modules it asks each part for
        /// is only visible in the source. Asking for a concrete subclass is the
        /// original defect, and it is invisible to every other check here
        /// because the servo never arrives to be dropped.
        /// </summary>
        [Fact]
        public void TheCaptureAsksEachPartForTheBaseServo()
        {
            var source = ReadKspHostSource();
            var start = source.IndexOf("private static List<object?>? BuildPartsRobotics", StringComparison.Ordinal);
            Assert.True(start >= 0, "BuildPartsRobotics was not found in KspHost.cs: this guard can no longer see what it checks");
            var end = source.IndexOf("\n        }", start, StringComparison.Ordinal);
            Assert.True(end > start, "could not find the end of BuildPartsRobotics");
            var body = source.Substring(start, end - start);

            Assert.Contains("GetModules<BaseServo>()", body, StringComparison.Ordinal);
            var perKind = body.IndexOf("GetModules<ModuleRobotic", StringComparison.Ordinal);
            Assert.True(perKind < 0,
                "the robotics capture asks a part for a NAMED servo kind. Every kind it does not name is dropped before it reaches the wire, "
                + "which is exactly how rotation servos were lost. Ask for BaseServo and let ServoCapture do the naming.");
        }

        /// <summary>
        /// Every concrete <see cref="BaseServo"/> in the game assembly.
        /// <c>GetTypes</c> throws on a partially-referenced assembly and hands
        /// back what it did load, which is what the caller's floor is for.
        /// </summary>
        private static List<Type> ConcreteServoTypes()
        {
            Type?[] all;
            try
            {
                all = typeof(BaseServo).Assembly.GetTypes();
            }
            catch (ReflectionTypeLoadException ex)
            {
                all = ex.Types;
            }

            return all.Where(t => t != null && !t.IsAbstract && typeof(BaseServo).IsAssignableFrom(t))
                      .Select(t => t!)
                      .ToList();
        }

        /// <summary>
        /// KspHost.cs, found by walking up from the test binary. The walk fails
        /// loudly rather than skipping: a source guard that cannot find its
        /// source has not checked anything, and silently reporting a pass is
        /// the failure mode it exists to avoid.
        /// </summary>
        private static string ReadKspHostSource()
        {
            var dir = new DirectoryInfo(AppContext.BaseDirectory);
            var searched = new List<string>();
            while (dir != null)
            {
                var candidate = Path.Combine(dir.FullName, "mod", "Gonogo.KSP", "KspHost.cs");
                searched.Add(candidate);
                if (File.Exists(candidate))
                {
                    return File.ReadAllText(candidate);
                }
                dir = dir.Parent;
            }

            throw new FileNotFoundException(
                "KspHost.cs not found walking up from " + AppContext.BaseDirectory
                + ". Looked at: " + string.Join(", ", searched));
        }
    }
}
