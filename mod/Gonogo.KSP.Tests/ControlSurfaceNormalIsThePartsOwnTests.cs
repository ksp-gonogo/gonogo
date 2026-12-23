using System;
using System.Reflection;
using System.Runtime.CompilerServices;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// A control surface names the transform it deflects in a field that hides the lifting
    /// surface's own of the same name. The flight model reads the lifting surface's, and an
    /// empty one is the part's own transform, which no deflection turns. So a craft read with
    /// its fins deflected gives the normals it has with them straight.
    /// </summary>
    public class ControlSurfaceNormalIsThePartsOwnTests
    {
        private const BindingFlags Instance = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;

        [Theory]
        [InlineData(typeof(ModuleControlSurface))]
        [InlineData(typeof(ModuleAeroSurface))]
        public void APartsConfigNamesTheDeflectedTransformOnTheControlSurfaceAlone(Type module)
        {
            /* The game finds the field a config value goes to by this same call, KSPField by KSPField. */
            var named = module.GetField("transformName", Instance)!;
            Assert.Equal(typeof(ModuleControlSurface), named.DeclaringType);

            var fin = (ModuleControlSurface)RuntimeHelpers.GetUninitializedObject(module);
            ((ModuleLiftingSurface)fin).transformName = "";
            named.SetValue(fin, "ctrlSrf");

            Assert.Equal("ctrlSrf", fin.transformName);
            Assert.Equal("", ((ModuleLiftingSurface)fin).transformName);
        }
    }
}
