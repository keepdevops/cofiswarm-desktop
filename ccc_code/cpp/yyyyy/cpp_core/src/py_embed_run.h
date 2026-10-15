#pragma once
// Run Python source and return str(result_var) from __main__.
// The caller holds the GIL. Include this after Python.h is safe to include.

#include <Python.h>
#include <string>

inline std::string py_embed_run(const char* code, const char* result_var) {
    PyObject* main_mod = PyImport_AddModule("__main__");
    PyObject* main_dict = PyModule_GetDict(main_mod);
    PyObject* ret = PyRun_String(code, Py_file_input, main_dict, main_dict);
    if (!ret) { PyErr_Print(); return ""; }
    Py_DECREF(ret);
    PyObject* val = PyDict_GetItemString(main_dict, result_var);
    if (!val) return "";
    PyObject* str_val = PyObject_Str(val);
    if (!str_val) return "";
    const char* s = PyUnicode_AsUTF8(str_val);
    std::string out = s ? s : "";
    Py_DECREF(str_val);
    return out;
}
